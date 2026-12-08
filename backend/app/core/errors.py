"""User-facing error handling: every failure carries a short, human, localized message.

Clients show/speak ``message`` as-is; ``code`` is for programmatic handling.
"""

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("sluh")


class AppError(Exception):
    def __init__(self, status: int, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}


DEFAULT_MESSAGES = {
    400: "Некорректный запрос.",
    401: "Нужно войти в аккаунт.",
    403: "Недостаточно прав для этого действия.",
    404: "Объект не найден.",
    409: "Конфликт данных. Обновите и повторите.",
    413: "Файл слишком большой.",
    422: "Проверьте введённые данные.",
    429: "Слишком много запросов. Подождите немного.",
    500: "Что-то пошло не так на сервере. Попробуйте ещё раз.",
    503: "Сервис временно недоступен. Попробуйте позже.",
}


def _body(code: str, message: str, details: dict | None = None) -> dict:
    return {"error": {"code": code, "message": message, "details": details or {}}}


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError):
        return JSONResponse(status_code=exc.status, content=_body(exc.code, exc.message, exc.details))

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_: Request, exc: StarletteHTTPException):
        msg = (
            exc.detail
            if isinstance(exc.detail, str) and not exc.detail.isascii()
            else DEFAULT_MESSAGES.get(exc.status_code, "Ошибка запроса.")
        )
        return JSONResponse(
            status_code=exc.status_code,
            content=_body(f"http_{exc.status_code}", msg),
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError):
        fields = [".".join(str(p) for p in e.get("loc", [])[1:]) for e in exc.errors()]
        return JSONResponse(
            status_code=422, content=_body("validation_error", DEFAULT_MESSAGES[422], {"fields": fields})
        )

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception):
        log.exception("Unhandled error: %s", exc)
        return JSONResponse(status_code=500, content=_body("internal_error", DEFAULT_MESSAGES[500]))
