from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    """Runtime configuration. Every secret comes from the environment (.env), never from git."""

    model_config = SettingsConfigDict(env_file=(".env", "../.env"), env_file_encoding="utf-8", extra="ignore")

    app_name: str = "SLUH API"
    environment: str = "development"
    database_url: str = "postgresql+psycopg://sluh:sluh@localhost:5432/sluh"

    jwt_secret: str = Field(default="change-me-in-env-please-use-32-chars-min", min_length=16)
    jwt_algorithm: str = "HS256"
    access_token_ttl_minutes: int = 60 * 24 * 7

    cors_origins: str = "*"
    data_dir: Path = REPO_ROOT / "data"
    default_region: str = "kokshetau-pilot"

    # Demo accounts are created by the seed script only when SEED_DEMO_ACCOUNTS=true.
    seed_demo_accounts: bool = True
    # Public demo stand: POST /auth/demo signs in as a seeded demo account without a password.
    # Never enable on a server with real users.
    demo_open_access: bool = False
    demo_password: str = "SluhDemo2026!"

    # AI vision. Provider order is tried left to right; "demo" is always the last resort
    # and every demo answer is explicitly flagged is_demo=true.
    vision_providers: str = "anthropic,yolo,demo"
    anthropic_api_key: str | None = None
    anthropic_model: str = "claude-haiku-4-5"
    anthropic_base_url: str = "https://api.anthropic.com"
    yolo_model_path: Path | None = None
    vision_timeout_s: float = 25.0

    # Optional caregiver notification channel.
    telegram_bot_token: str | None = None

    # Push notifications through the Expo Push Service (delivers to FCM on Android and APNs on iOS).
    # Works without a token; EXPO_ACCESS_TOKEN is needed only if "enhanced push security" is on.
    push_enabled: bool = True
    expo_push_url: str = "https://exp.host/--/api/v2/push/send"
    expo_receipts_url: str = "https://exp.host/--/api/v2/push/getReceipts"
    expo_access_token: str | None = None

    # Trusted contacts & live location.
    invite_ttl_hours: int = 24
    location_history_days: int = Field(default=7, ge=0, le=90)
    stale_location_minutes: int = 5
    monitor_interval_s: int = 60  # background check for stale locations; 0 disables
    admin_public_url: str = "http://localhost:8080"
    # Times inside notification texts ("Маршрут начат в 14:30"). Kazakhstan is UTC+5 nationwide.
    display_timezone: str = "Asia/Almaty"

    public_map_url: str = "https://www.openstreetmap.org/?mlat={lat}&mlon={lon}#map=19/{lat}/{lon}"

    def assert_safe_for_production(self) -> None:
        """Refuse to start a production server with the default JWT secret."""
        if self.environment == "production" and (
            self.jwt_secret.startswith("change-me") or len(self.jwt_secret) < 32
        ):
            raise RuntimeError("JWT_SECRET must be set to a random string of 32+ characters in production.")

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def vision_provider_list(self) -> list[str]:
        return [p.strip().lower() for p in self.vision_providers.split(",") if p.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
