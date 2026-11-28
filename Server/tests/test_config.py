"""R14: production refuses to start with the placeholder secret key; dev is unchanged."""
import pytest
from pydantic import ValidationError

from app.core.config import DEFAULT_SECRET_KEY, Settings


def test_production_refuses_the_default_or_a_blank_secret_key():
    with pytest.raises(ValidationError, match="WW_SECRET_KEY"):
        Settings(ww_env="production", ww_secret_key=DEFAULT_SECRET_KEY)
    with pytest.raises(ValidationError):
        Settings(ww_env="Production", ww_secret_key="   ")


def test_production_starts_with_a_real_key():
    assert Settings(ww_env="production", ww_secret_key="x" * 48).is_production


def test_development_keeps_the_default_key():
    dev = Settings(ww_env="development", ww_secret_key=DEFAULT_SECRET_KEY)
    assert not dev.is_production and dev.ww_secret_key == DEFAULT_SECRET_KEY
