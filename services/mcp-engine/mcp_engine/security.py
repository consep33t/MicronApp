"""Raw ASGI Local Security Middleware (Bearer Token + Host + Origin Guard).

Uses pure ASGI middleware (NOT Starlette BaseHTTPMiddleware) to prevent
streaming deadlocks / ClosedResourceError with MCP Streamable HTTP.
"""

from __future__ import annotations

import hmac
from collections.abc import Iterable
from urllib.parse import parse_qs

from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

ALLOWED_ORIGINS = frozenset(
    {
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "http://127.0.0.1:1420",
        "http://localhost:1420",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    }
)


def _get_header(headers: Iterable[tuple[bytes, bytes]], name: bytes) -> str:
    lower = name.lower()
    for k, v in headers:
        if k.lower() == lower:
            return v.decode("latin-1").strip()
    return ""


def _is_valid_local_host(host: str) -> bool:
    if not host:
        return True
    hostname = host.split(":", 1)[0].lower()
    return hostname in {"127.0.0.1", "localhost", "testserver"}


class RawLocalSecurityMiddleware:
    """Enforces local-only Host, safe Origin, and Bearer token authentication."""

    def __init__(
        self,
        app: ASGIApp,
        expected_token: str,
        public_paths: frozenset[str] = frozenset({"/health"}),
        allowed_origins: frozenset[str] = ALLOWED_ORIGINS,
    ) -> None:
        self.app = app
        self.expected_token = expected_token
        self.public_paths = public_paths
        self.allowed_origins = allowed_origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        scope_type = scope.get("type")
        if scope_type not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return

        headers = scope.get("headers", [])
        path = str(scope.get("path", ""))
        host = _get_header(headers, b"host")
        origin = _get_header(headers, b"origin")

        if not _is_valid_local_host(host):
            await self._reject(scope_type, send, 403, "Forbidden: invalid Host header")
            return

        if origin and origin not in self.allowed_origins:
            await self._reject(scope_type, send, 403, f"Forbidden: disallowed Origin {origin!r}")
            return

        # Handle CORS preflight for explicitly allowed local UI origins
        if scope_type == "http" and scope.get("method") == "OPTIONS" and origin in self.allowed_origins:
            preflight = Response(
                status_code=204,
                headers={
                    "Access-Control-Allow-Origin": origin,
                    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                    "Access-Control-Allow-Headers": "Authorization, Content-Type",
                },
            )
            await preflight(scope, receive, send)
            return

        async def _send_with_cors(message: Message) -> None:
            if (
                scope_type == "http"
                and origin in self.allowed_origins
                and message.get("type") == "http.response.start"
            ):
                raw_headers = list(message.get("headers", []))
                raw_headers.append((b"access-control-allow-origin", origin.encode("latin-1")))
                message = {**message, "headers": raw_headers}
            await send(message)

        if scope_type == "http" and path in self.public_paths:
            await self.app(scope, receive, _send_with_cors)
            return

        auth_header = _get_header(headers, b"authorization")
        token = ""
        if auth_header.startswith("Bearer "):
            token = auth_header[7:].strip()
        elif scope_type == "websocket":
            qs = parse_qs(scope.get("query_string", b"").decode("latin-1"))
            token = (qs.get("token") or [""])[0].strip()

        if not token or not hmac.compare_digest(token, self.expected_token):
            await self._reject(scope_type, send, 401, "Unauthorized: missing or invalid Bearer token")
            return

        await self.app(scope, receive, _send_with_cors)

    async def _reject(self, scope_type: str, send: Send, status_code: int, detail: str) -> None:
        if scope_type == "websocket":
            await send({"type": "websocket.close", "code": 4401 if status_code == 401 else 4403})
            return
        response = JSONResponse({"error": detail}, status_code=status_code)
        await response({"type": "http"}, self._empty_receive, send)

    @staticmethod
    async def _empty_receive() -> dict[str, object]:
        return {"type": "http.request", "body": b"", "more_body": False}
