"""Run the Photoshop Bridge on its loopback port for the lifetime of ComfyUI."""

import logging

from aiohttp import web
from comfy.cli_args import args
from server import PromptServer

NODE_CLASS_MAPPINGS = {}
log = logging.getLogger(__name__)


async def bridge_lifecycle(_app):
    runner = None
    try:
        from .bridge.engine import Engine
        from .bridge.server import application, load_settings

        if args.tls_keyfile and args.tls_certfile:
            raise ValueError("The Photoshop bridge extension requires a local HTTP ComfyUI endpoint.")
        if not 1 <= args.port <= 65535 or args.port == 7823:
            raise ValueError("ComfyUI must use a fixed port other than 7823.")

        load_settings()
        bridge = application(Engine(f"http://127.0.0.1:{args.port}"), managed_by_comfy=True)
        runner = web.AppRunner(bridge, access_log=None, shutdown_timeout=5)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", 7823).start()
        log.info("Photoshop AI Diffusion Bridge: http://127.0.0.1:7823 (ComfyUI port %d)", args.port)
    except Exception:
        log.exception("Photoshop AI Diffusion Bridge could not start; ComfyUI will continue")
        if runner is not None:
            await runner.cleanup()
            runner = None

    try:
        yield
    finally:
        if runner is not None:
            await runner.cleanup()


PromptServer.instance.app.cleanup_ctx.append(bridge_lifecycle)
