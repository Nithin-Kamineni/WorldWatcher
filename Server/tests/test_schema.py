"""The throwaway DB is built from 001_schema.sql. These checks keep that file honest: if a
migration adds a table or column the SQL file does not, every other test would be running
against a schema the app does not have."""
import psycopg2
from alembic.config import Config
from alembic.script import ScriptDirectory

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app.core.config import settings
from app.core.database import Base

from .conftest import SERVER_ROOT


def _query(sql):
    conn = psycopg2.connect(
        host=settings.ww_db_host,
        port=settings.ww_db_port,
        user=settings.ww_db_user,
        password=settings.ww_db_password,
        dbname=settings.ww_db_name,
    )
    try:
        cur = conn.cursor()
        cur.execute(sql)
        return cur.fetchall()
    finally:
        conn.close()


def test_every_orm_column_exists_in_the_built_schema():
    present = set(
        _query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'")
    )
    missing = [
        f"{table.name}.{column.name}"
        for table in Base.metadata.tables.values()
        for column in table.columns
        if (table.name, column.name) not in present
    ]
    assert not missing, f"001_schema.sql is missing ORM columns: {missing}"


def test_schema_is_stamped_at_alembic_head():
    cfg = Config(str(SERVER_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_ROOT / "alembic"))
    (version,) = _query("SELECT version_num FROM alembic_version")[0]
    assert version in ScriptDirectory.from_config(cfg).get_heads()
