"""Inspect live resources and compile graphs locally. Never submit prompts or image data."""
import argparse
import asyncio
from contextlib import suppress

from PyQt5.QtCore import QByteArray, QCoreApplication
from .engine import image_from_pixels, prepare_work
from ai_diffusion.backend import workflow
from ai_diffusion.backend.api import InpaintMode
from ai_diffusion.backend.client import resolve_arch
from ai_diffusion.backend.comfy_client import ComfyClient
from ai_diffusion.files import File, FileCollection, FileFormat, FileLibrary
from ai_diffusion.image import Bounds, Mask
from ai_diffusion.settings import settings
from ai_diffusion.style import Styles


def inspect_edit_modes(style, models, files, image, mask):
    arch = resolve_arch(style, models)
    linked = style if arch.supports_edit else Styles.list().find(style.linked_edit_style)
    cases = []
    if linked and linked.preferred_checkpoint(models.checkpoints) != "not-found":
        cases.extend([(linked, None, InpaintMode.automatic, True), (linked, mask, InpaintMode.custom, True)])
    if not arch.is_edit:
        cases.extend([(style, mask, InpaintMode.custom, False), (style, mask, InpaintMode.replace_background, False)])
    for target, selection, mode, editing in cases:
        work = prepare_work(target, models, files, *image.extent, "landscape", "", 1, image, selection,
                            mode, seed=42, editing=editing, prompt_style=style,
                            custom=dict(fill="border", seamless=True, focus=False),
                            selection_size=selection.bounds.extent if selection else None)
        graph = workflow.create(work, models)
        missing = {n["class_type"] for n in graph.root.values() if n["class_type"] not in models.node_inputs}
        if missing or (editing and not work.conditioning.edit_reference):
            raise ValueError(f"{style.name}: {mode.name}, edit={editing}, missing={missing}")
        print(f"  {mode.name}, edit={editing}: {graph.node_count} nodes")


async def inspect(port, edit_modes=False, live=False):
    app = QCoreApplication.instance() or QCoreApplication([])
    async def process_events():
        while True:
            app.processEvents()
            await asyncio.sleep(.015)
    pump = asyncio.create_task(process_events())
    try:
        settings.check_server_resources = False
        client = ComfyClient(f"http://127.0.0.1:{port}")
        await client.connect()
        async for _ in client.discover_models(False):
            pass
        models = client.models
        print(f"{len(models.checkpoints)} recognized checkpoints, {len(models.loras)} LoRAs")
        files = FileLibrary(FileCollection(), FileCollection())
        files.loras.extend([File.remote(name, FileFormat.lora) for name in models.loras])
        image = image_from_pixels(bytes(1024 * 1024 * 3), 1024, 1024, 3)
        mask = Mask(Bounds(256, 256, 512, 512), QByteArray(bytes([255]) * 512**2))
        for style in Styles.list():
            checkpoint = style.preferred_checkpoint(models.checkpoints)
            if checkpoint == "not-found":
                continue
            print(f"\n{style.name}: {checkpoint}")
            if live:
                for selection in (None, mask):
                    try:
                        work = prepare_work(style, models, files, *image.extent, "landscape", "", .3,
                                            image, selection, InpaintMode.fill, seed=42, live=True,
                                            selection_size=selection.bounds.extent if selection else None)
                        graph = workflow.create(work, models)
                        missing = {n["class_type"] for n in graph.root.values() if n["class_type"] not in models.node_inputs}
                        if missing:
                            raise ValueError(f"Missing nodes: {missing}")
                        print(f"  {work.kind.name}: {work.sampling.sampler} {work.sampling.total_steps}, {graph.node_count} nodes")
                    except (ValueError, RuntimeError) as error:
                        print(f"  Live unavailable: {error}")
                continue
            if edit_modes:
                inspect_edit_modes(style, models, files, image, mask)
                continue
            for label, strength, canvas, selection in [
                ("Generate", 1, None, None), ("Refine", .6, image, None),
                ("Fill", 1, image, mask), ("Refine Region", .6, image, mask)
            ]:
                try:
                    work = prepare_work(style, models, files, 1024, 1024, "landscape", "",
                                        strength, canvas, selection)
                    graph = workflow.create(work, models)
                    missing = sorted({n["class_type"] for n in graph.root.values()
                                      if n["class_type"] not in models.node_inputs})
                    if missing:
                        raise ValueError("Missing nodes: " + ", ".join(missing))
                    print(f"  {label}: {graph.node_count} nodes")
                    if label == "Generate":
                        for node in graph.root.values():
                            for key in ("clip_name", "vae_name"):
                                if key in node["inputs"]:
                                    print(f"    {key}: {node['inputs'][key]}")
                except (RuntimeError, ValueError, KeyError, AssertionError) as exc:
                    print(f"  {label}: unavailable: {exc}")
    finally:
        pump.cancel()
        with suppress(asyncio.CancelledError):
            await pump


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--comfy-port", type=int, default=8188)
    parser.add_argument("--edit-modes", action="store_true")
    parser.add_argument("--live", action="store_true")
    options = parser.parse_args()
    asyncio.run(inspect(options.comfy_port, options.edit_modes, options.live))
