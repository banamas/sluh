import threading
import time
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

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
