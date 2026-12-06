"""stdio Thin Proxy for external AI Agents (agy, Claude Code, Codex).

Prevents dual-owner COM port conflicts:
- If a GUI daemon is already active (engine.lock.json + /health == 200),
  forwards JSON-RPC lines over HTTP to the active daemon with its Bearer token.
- Otherwise runs the local MCPServer over stdio as single-owner.
"""

from __future__ import annotations

import argparse
import pathlib
import sys

import httpx

from mcp_engine.config import EngineConfig, read_lockfile
from mcp_engine.server import create_app


def _find_active_daemon() -> tuple[str, str] | None:
    lock = read_lockfile()
    if not lock:
        return None
    port = lock.get("port")
    token = lock.get("token")
    if not isinstance(port, int) or not isinstance(token, str):
        return None
    base = f"http://127.0.0.1:{port}"
    try:
        resp = httpx.get(f"{base}/health", timeout=1.5)
        if resp.status_code == 200:
            return f"{base}/mcp/", token
    except httpx.HTTPError:
        return None
    return None


def _run_http_proxy(mcp_url: str, token: str) -> None:
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    with httpx.Client(timeout=60.0, follow_redirects=True) as client:
        for line in sys.stdin:
            payload = line.strip()
            if not payload:
                continue
            resp = client.post(mcp_url, content=payload.encode("utf-8"), headers=headers)
            if resp.text.strip():
                sys.stdout.write(resp.text.strip() + "\n")
                sys.stdout.flush()


def main() -> None:
    parser = argparse.ArgumentParser(description="micronApp stdio MCP Thin Proxy")
    parser.add_argument("--workspace", default=".", help="Workspace root directory")
    args = parser.parse_args()

    active = _find_active_daemon()
    if active is not None:
        mcp_url, token = active
        _run_http_proxy(mcp_url, token)
        return

    cfg = EngineConfig(workspace_root=pathlib.Path(args.workspace).resolve())
    _app, state = create_app(cfg)
    state.mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
