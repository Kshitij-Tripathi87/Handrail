"""Process entry points for stdio development and private Streamable HTTP deployments."""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Any

from handrail.config import HandrailConfig, load_config
from handrail.crypto.envelope import LocalKeyProvider
from handrail.mcp.server import _agent_principal, create_server
from handrail.services.backend import HandrailBackend
from handrail.services.worker import HandrailWorker
from handrail.slack.approval import start_socket_mode

logger = logging.getLogger("handrail")


def build_runtime(config: HandrailConfig) -> tuple[HandrailBackend, HandrailWorker, Any]:
    cipher = LocalKeyProvider.from_env(config.database.encryption_key_env)
    backend = HandrailBackend(config, cipher)
    worker = HandrailWorker(config, backend)
    return backend, worker, create_server(config, backend)


async def _run_services(
    *, server_task: Any, backend: HandrailBackend, worker: HandrailWorker
) -> None:
    tasks = [
        asyncio.create_task(server_task, name="handrail-mcp"),
        asyncio.create_task(
            start_socket_mode(await backend.slack_app(), backend.config), name="handrail-slack"
        ),
        asyncio.create_task(worker.run(), name="handrail-worker"),
    ]
    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    for task in done:
        error = task.exception()
        if error:
            raise error
    raise RuntimeError("a Handrail service stopped unexpectedly")


async def serve_stdio(config_path: str) -> None:
    config = load_config(config_path)
    backend, worker, server = build_runtime(config)
    errors = await backend.preflight()
    if errors:
        raise RuntimeError("startup preflight failed: " + ", ".join(errors))
    agent_name = os.environ.get("HANDRAIL_AGENT_NAME")
    if not agent_name and len(config.agents) == 1:
        agent_name = next(iter(config.agents))
    if not agent_name or agent_name not in config.agents:
        raise ValueError("set HANDRAIL_AGENT_NAME to a configured agent for stdio mode")
    identity = _agent_principal.set(config.agents[agent_name].principal)
    try:
        await _run_services(server_task=server.run_stdio_async(), backend=backend, worker=worker)
    finally:
        _agent_principal.reset(identity)


async def serve_http(config_path: str) -> None:
    import uvicorn

    config = load_config(config_path)
    backend, worker, server = build_runtime(config)
    errors = await backend.preflight()
    if errors:
        raise RuntimeError("startup preflight failed: " + ", ".join(errors))
    app = create_authenticated_http_app(server, config)
    uvicorn_config = uvicorn.Config(
        app,
        host=config.mcp.host,
        port=config.mcp.port,
        log_level="info",
        access_log=False,
    )
    http_server = uvicorn.Server(uvicorn_config)
    await _run_services(server_task=http_server.serve(), backend=backend, worker=worker)


def create_authenticated_http_app(server: Any, config: HandrailConfig) -> Any:
    """Expose a private authenticated MCP ASGI app with DNS-rebinding host checks."""
    from mcp.server.streamable_http import TransportSecuritySettings  # type: ignore[attr-defined]

    app = server.streamable_http_app(
        transport_security=TransportSecuritySettings(allowed_hosts=list(config.mcp.allowed_hosts)),
        host=config.mcp.allowed_hosts[0],
    )
    from handrail.mcp.server import AgentAuthASGI

    return AgentAuthASGI(app, config)
