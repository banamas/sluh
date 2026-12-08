import threading
import time
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import AppError
from app.core.security import create_access_token, hash_password, verify_password
from app.db.session import get_db
from app.models import User
from app.schemas import LoginIn, RegisterIn, TokenOut, UserOut

router = APIRouter(prefix="/auth", tags=["auth"])


def _token(user: User) -> TokenOut:
    token, ttl = create_access_token(user.id, user.role)
    return TokenOut(access_token=token, expires_in=ttl, user=UserOut.model_validate(user))


@router.post("/register", response_model=TokenOut, status_code=201)
def register(body: RegisterIn, db: Session = Depends(get_db)) -> TokenOut:
    email = body.email.lower()
    if db.scalar(select(User).where(func.lower(User.email) == email)):
        raise AppError(409, "email_taken", "Аккаунт с таким email уже существует.")
    user = User(
        email=email,
        password_hash=hash_password(body.password),
        full_name=body.full_name,
        role=body.role,
        phone=body.phone,
        language=body.language,
    )
    db.add(user)
    db.commit()
    return _token(user)


_failures: dict[str, deque[float]] = defaultdict(deque)
_lock = threading.Lock()
MAX_FAILURES = 10
WINDOW_S = 15 * 60


def _too_many(key: str) -> bool:
    now = time.monotonic()
    with _lock:
        q = _failures[key]
        while q and now - q[0] > WINDOW_S:
            q.popleft()
        return len(q) >= MAX_FAILURES


def _fail(key: str) -> None:
    with _lock:
        _failures[key].append(time.monotonic())


def reset_login_limits() -> None:
    with _lock:
        _failures.clear()


DEMO_EMAILS = {"ADMIN": "admin@demo.sluh.kz", "CAREGIVER": "caregiver@demo.sluh.kz", "USER": "user@demo.sluh.kz"}


class DemoIn(BaseModel):
    role: str = "ADMIN"


@router.post("/demo", response_model=TokenOut)
def demo_login(body: DemoIn, db: Session = Depends(get_db)) -> TokenOut:
    """Password-less sign-in to a seeded demo account. Only when DEMO_OPEN_ACCESS=true."""
    if not get_settings().demo_open_access:
        raise AppError(404, "demo_disabled", "Демо-вход без пароля выключен на этом сервере.")
    email = DEMO_EMAILS.get(body.role.upper())
    if not email:
        raise AppError(422, "bad_role", "Роль должна быть ADMIN, CAREGIVER или USER.")
    user = db.scalar(select(User).where(func.lower(User.email) == email, User.is_demo.is_(True)))
    if not user or not user.is_active:
        raise AppError(404, "demo_missing", "Демо-аккаунт не создан (SEED_DEMO_ACCOUNTS=false?).")
    return _token(user)


@router.post("/login", response_model=TokenOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)) -> TokenOut:
    key = f"{body.email.lower()}|{request.client.host if request.client else '-'}"
    if _too_many(key):
        raise AppError(429, "too_many_attempts", "Слишком много неудачных попыток входа. Попробуйте через 15 минут.")
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    if not user or not verify_password(body.password, user.password_hash):
        _fail(key)
        raise AppError(401, "bad_credentials", "Неверный email или пароль.")
    if not user.is_active:
        raise AppError(403, "account_disabled", "Аккаунт отключён. Обратитесь к администратору.")
    return _token(user)
