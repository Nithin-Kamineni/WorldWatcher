"""Central settings, loaded from environment variables / .env via pydantic-settings."""
import os
from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_SECRET_KEY = "dev-secret-change-me"
PRODUCTION_ENVS = {"production", "prod"}

_HERE = os.path.dirname(os.path.abspath(__file__))
_SERVER_ROOT = os.path.normpath(os.path.join(_HERE, "..", ".."))


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=os.path.join(_SERVER_ROOT, ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # "development" (the default) or "production". Production refuses to start with the
    # placeholder secret key below (checklist R14); dev behaviour is unchanged.
    ww_env: str = "development"
    ww_secret_key: str = DEFAULT_SECRET_KEY

    ww_db_host: str = "localhost"
    ww_db_port: int = 5432
    ww_db_name: str = "WorldWatcher_DB"
    ww_db_user: str = "postgres"
    ww_db_password: str = ""

    ww_assets_dir: str = "../Database/Maintainance/assets"
    ww_asset_upload_max_mb: int = 25

    # Map editor (Plan/phase1-api-contract.md). A tile row that no document or snapshot
    # references is only garbage-collected once it is older than this grace, so a tile
    # uploaded just before the PATCH that will reference it is never swept mid-save.
    ww_editor_tile_gc_grace_s: int = 600
    # ED1a: besides the GC after every document save, a project's tiles are swept when it is
    # opened (in the background, at most once per grace) and every project is swept on this
    # interval from the app's lifespan (0 = off). Same rule: unreferenced and older than the grace.
    ww_editor_tile_sweep_interval_s: int = 21600
    ww_editor_tile_max_mb: int = 8

    # Vite falls back to 5174, 5175, ... when 5173 is already taken (a second `npm run dev`,
    # or a stale one holding the port). Allowing only 5173 made that fallback look exactly
    # like a dead backend: the page loads, every request fails CORS, the app sits spinning.
    # The whole fallback range is allowed instead, so the symptom cannot recur.
    ww_cors_origins: str = ",".join(
        f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in range(5173, 5181)
    )

    ww_host: str = "0.0.0.0"
    # Kept in step with Client/.env, which is what the browser actually calls; this said 8000
    # long after the client moved to 8006.
    ww_port: int = 8009
    ww_debug: bool = True

    @property
    def is_production(self) -> bool:
        return self.ww_env.strip().lower() in PRODUCTION_ENVS

    @model_validator(mode="after")
    def _refuse_default_secret_in_production(self) -> "Settings":
        # Raised while the settings are built at import time, so uvicorn exits before it
        # binds a port instead of serving production traffic signed with a public key.
        if self.is_production and (not self.ww_secret_key.strip() or self.ww_secret_key == DEFAULT_SECRET_KEY):
            raise ValueError(
                "WW_ENV is production but WW_SECRET_KEY is unset or still the default "
                f"'{DEFAULT_SECRET_KEY}'. Set WW_SECRET_KEY to a long random value."
            )
        return self

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.ww_cors_origins.split(",") if o.strip()]

    @property
    def assets_dir(self) -> str:
        return os.path.normpath(os.path.join(_SERVER_ROOT, self.ww_assets_dir))

    @property
    def async_database_url(self) -> str:
        return (
            f"postgresql+asyncpg://{self.ww_db_user}:{self.ww_db_password}"
            f"@{self.ww_db_host}:{self.ww_db_port}/{self.ww_db_name}"
        )

    @property
    def sync_database_url(self) -> str:
        """Used by Alembic, which drives migrations synchronously."""
        return (
            f"postgresql+psycopg2://{self.ww_db_user}:{self.ww_db_password}"
            f"@{self.ww_db_host}:{self.ww_db_port}/{self.ww_db_name}"
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
