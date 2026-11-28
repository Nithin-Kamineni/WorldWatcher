"""Backend test harness (checklist R9).

Every run gets its own throwaway PostgreSQL database, named WorldWatcher_test_<random>, built
from Database/Maintainance/sql/001_schema.sql (the full, idempotent schema - the alembic
baseline is a no-op that assumes it was applied) and then stamped at alembic head, exactly how
a fresh install is set up. The database is dropped when the session ends, pass or fail.

The server (host, port, user, password) comes from the usual WW_DB_* settings - Server/.env
locally, environment variables in CI. Only the database NAME is overridden, and it is set in
the environment before `app` is imported, so the app's settings, engine and alembic all point
at the throwaway database and can never reach WorldWatcher_DB.

Uploaded assets go to a temp directory for the same reason (WW_ASSETS_DIR).
"""
import os
import shutil
import sys
import tempfile
import uuid
from pathlib import Path

import pytest

SERVER_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = SERVER_ROOT.parent
SCHEMA_SQL = REPO_ROOT / "Database" / "Maintainance" / "sql" / "001_schema.sql"

TEST_DB_NAME = f"WorldWatcher_test_{uuid.uuid4().hex[:10]}"
ASSETS_DIR = tempfile.mkdtemp(prefix="ww_test_assets_")

# Must happen before anything imports app.core.config (settings are built at import time).
os.environ["WW_DB_NAME"] = TEST_DB_NAME
os.environ["WW_ASSETS_DIR"] = ASSETS_DIR
os.environ.setdefault("WW_ENV", "test")
sys.path.insert(0, str(SERVER_ROOT))

import psycopg2  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402

from app.core.config import settings  # noqa: E402

assert settings.ww_db_name == TEST_DB_NAME, "test DB override did not take effect"
assert settings.ww_db_name.startswith("WorldWatcher_test_")


def _admin_connection():
    conn = psycopg2.connect(
        host=settings.ww_db_host,
        port=settings.ww_db_port,
        user=settings.ww_db_user,
        password=settings.ww_db_password,
        dbname="postgres",
        connect_timeout=10,
    )
    conn.autocommit = True
    return conn


def _create_database() -> None:
    admin = _admin_connection()
    try:
        admin.cursor().execute(f'CREATE DATABASE "{TEST_DB_NAME}"')
    finally:
        admin.close()

    conn = psycopg2.connect(
        host=settings.ww_db_host,
        port=settings.ww_db_port,
        user=settings.ww_db_user,
        password=settings.ww_db_password,
        dbname=TEST_DB_NAME,
        connect_timeout=10,
    )
    conn.autocommit = True
    try:
        conn.cursor().execute(SCHEMA_SQL.read_text(encoding="utf-8"))
    finally:
        conn.close()

    from alembic import command
    from alembic.config import Config

    cfg = Config(str(SERVER_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_ROOT / "alembic"))
    command.stamp(cfg, "head")


def _drop_database() -> None:
    admin = _admin_connection()
    try:
        # WITH (FORCE) (PG13+) closes any connection a failed test left open.
        admin.cursor().execute(f'DROP DATABASE IF EXISTS "{TEST_DB_NAME}" WITH (FORCE)')
    finally:
        admin.close()


@pytest.fixture(scope="session", autouse=True)
def test_database():
    _create_database()
    try:
        yield TEST_DB_NAME
    finally:
        _drop_database()
        shutil.rmtree(ASSETS_DIR, ignore_errors=True)


@pytest.fixture(scope="session")
async def client(test_database):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
    from sqlalchemy.pool import NullPool

    from app.core.database import get_db
    from app.main import app

    # NullPool: no connection outlives the request that opened it, so nothing is left
    # holding the database when it is dropped.
    engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
    sessions = async_sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    async def override_get_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api") as http:
        yield http
    app.dependency_overrides.clear()
    await engine.dispose()
    # Background work that outlives a request (export jobs) opens its own sessions on the
    # app's pooled engine, not through get_db; close those connections on this loop too.
    from app.core.database import engine as app_engine

    await app_engine.dispose()


# ---- Small factories shared by the tests -----------------------------------------------


async def _ok(response, status=200):
    assert response.status_code == status, f"{response.status_code}: {response.text}"
    return response.json() if response.content else None


@pytest.fixture
def ok():
    return _ok


@pytest.fixture
async def world(client):
    return await _ok(await client.post("/worlds", json={"name": f"Test World {uuid.uuid4().hex[:6]}"}), 201)


@pytest.fixture
async def campaign(client, world):
    return await _ok(
        await client.post("/campaigns", json={"world_id": world["id"], "name": "Test Campaign"}), 201
    )


# Smallest valid PNG (1x1, transparent).
PNG_1PX = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082"
)


@pytest.fixture
def png_bytes():
    # Unique per call: uploads are de-duplicated by sha256.
    return PNG_1PX + uuid.uuid4().bytes


@pytest.fixture
async def map_asset(client, png_bytes):
    return await _ok(
        await client.post(
            "/assets/upload",
            params={"asset_type": "map"},
            files={"file": ("map.png", png_bytes, "image/png")},
        ),
        201,
    )
