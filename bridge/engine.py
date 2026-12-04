import asyncio
from contextlib import suppress
from dataclasses import dataclass, field
from time import monotonic

from PyQt5.QtCore import QByteArray
from PyQt5.QtGui import QImage
from ai_diffusion.backend.api import ConditioningInput, ControlInput, InpaintMode, UpscaleInput, WorkflowKind
from ai_diffusion.backend.resources import ControlMode, UpscalerName
from ai_diffusion.backend.client import ClientEvent, MissingResources, loras_to_upload, resolve_arch
from ai_diffusion.backend.comfy_client import ComfyClient
from ai_diffusion.backend import workflow
from ai_diffusion.files import File, FileCollection, FileFormat, FileLibrary
from ai_diffusion.image import Bounds, Extent, Image, Mask
from ai_diffusion.settings import PerformanceSettings, settings
from ai_diffusion.style import Styles
from .conditioning import build_conditioning, control_catalog, split_layers


MAX_PIXELS = 8 * 1024 * 1024
MAX_UPSCALED_PIXELS = 32 * 1024 * 1024


def available_upscalers(models):
    preferred = [m.value for m in (UpscalerName.default, UpscalerName.fast_4x, UpscalerName.quality,
                                    UpscalerName.sharp)]
    omitted = {UpscalerName.fast_2x.value, UpscalerName.fast_3x.value}
    return sorted((m for m in models.upscalers if m not in omitted),
                  key=lambda m: (preferred.index(m) if m in preferred else len(preferred), m))


def prepare_upscale(options, image, models, files, style, prompt, negative, strength, conditioning=None):
    factor, model = options["factor"], options["model"]
    if model not in models.upscalers and not (options["refine"] and factor == 1 and not model):
        raise ValueError("Upscale model unavailable: " + model)
    if not options["refine"]:
        return workflow.prepare_upscale_simple(image, model, factor)
    arch = resolve_arch(style, models)
    if not options["use_prompt"]:
        conditioning = ConditioningInput("Enhance image quality. Preserve original content." if arch.is_edit else "4k uhd")
    elif conditioning is None:
        conditioning = ConditioningInput(prompt, negative)
    guidance = options["guidance"]
    if not arch.is_edit and guidance and models.for_arch(arch).find_control(ControlMode.blur):
        conditioning.control.append(ControlInput(ControlMode.blur, None, guidance))
    return workflow.prepare(WorkflowKind.upscale_tiled, image, conditioning, style, workflow.generate_seed(),
                            models, files, PerformanceSettings(batch_size=1),
                            strength=1.0 if arch.is_edit else strength, upscale_factor=factor,
                            upscale=UpscaleInput(model, options["overlap"]))


def image_from_pixels(data, width, height, components):
    fmt = {3: QImage.Format_RGB888, 4: QImage.Format_RGBA8888}[components]
    if len(data) != width * height * components:
        raise ValueError("Canvas byte count differs from dimensions")
    qimage = QImage(bytes(data), width, height, width * components, fmt)
    return Image(qimage.copy())


def result_pixels(image):
    qimage = image._qimage.convertToFormat(QImage.Format_RGBA8888)
    return qimage.constBits().asstring(qimage.byteCount())


def prepare_work(style, models, files, width, height, prompt, negative, strength, image=None,
                 mask=None, mode=InpaintMode.automatic, conditioning=None):
    seed = workflow.generate_seed()
    arch = resolve_arch(style, models)
    if mask and mode is InpaintMode.automatic:
        mode = workflow.detect_inpaint_mode(Extent(width, height), mask.bounds)
    cond = workflow.prepare_prompts(conditioning or ConditioningInput(prompt, negative), style, seed, arch,
                                    inpaint=mode if mask else None, files=files)
    kind = WorkflowKind.generate if strength == 1 else WorkflowKind.refine
    inpaint = None
    if mask:
        kind = WorkflowKind.inpaint if strength == 1 else WorkflowKind.refine_region
        inpaint = workflow.detect_inpaint(mode, mask.bounds, arch, cond.conditioning, strength)
    if kind is WorkflowKind.refine and image is None:
        raise ValueError("Refine needs canvas pixels")
    return workflow.prepare(kind, image if image is not None else Extent(width, height),
                            cond.conditioning, style, seed, models, files,
                            PerformanceSettings(batch_size=1), strength=strength, loras=cond.loras,
                            mask=mask, inpaint=inpaint)


class PhotoshopComfyClient(ComfyClient):
    async def upload_loras(self, work, local_job_id):
        # The shared ComfyUI model directories are managed outside this project.
        missing = [file.name for file in loras_to_upload(work, self.models)]
        if missing:
            raise ValueError("LoRAs missing on the server: " + ", ".join(missing))

    async def _post(self, op, data):
        if op == "prompt":
            missing = sorted({node["class_type"] for node in data["prompt"].values()
                              if node["class_type"] not in self.models.node_inputs})
            if missing:
                raise ValueError("Missing ComfyUI nodes: " + ", ".join(missing))
        return await super()._post(op, data)


@dataclass
class Job:
    width: int
    height: int
    state: str = "queued"
    progress: float = 0
    error: str = ""
    image: Image | None = None
    touched: float = field(default_factory=monotonic)

    def fail(self, message):
        self.state, self.error, self.image = "error", message, None


class Engine:
    def __init__(self, url):
        self.url = url
        self.client = None
        self.listener = None
        self.connected = asyncio.Event()
        self.lock = asyncio.Lock()
        self.files = FileLibrary(FileCollection(), FileCollection())
        self.jobs: dict[str, Job] = {}

    async def connect(self):
        async with self.lock:
            if self.client and self.connected.is_set():
                return
            await self.close()
            client = PhotoshopComfyClient(self.url)
            # Gate by the selected graph's resources. Optional modes have independent needs.
            settings.check_server_resources = False
            try:
                await client.connect()
                async for _ in client.discover_models(refresh=False):
                    pass
            except MissingResources as exc:
                raise ValueError(str(exc.missing)) from exc
            self.files = FileLibrary(FileCollection(), FileCollection())
            self.files.loras.extend([File.remote(x, FileFormat.lora) for x in client.models.loras])
            self.client = client
            self.listener = asyncio.create_task(self.listen(client))
            try:
                await asyncio.wait_for(self.connected.wait(), 15)
            except BaseException:
                await self.close()
                raise

    def styles(self):
        if not self.client:
            return []
        result = []
        for style in Styles.list():
            cp = style.preferred_checkpoint(self.client.models.checkpoints)
            if cp == "not-found":
                continue
            sampling = workflow.sampling_from_style(style, 1.0, False)
            arch = resolve_arch(style, self.client.models)
            result.append({"id": style.filename, "name": style.name, "checkpoint": cp,
                           "sampler": sampling.sampler, "scheduler": sampling.scheduler,
                           "steps": sampling.total_steps, "cfg": sampling.cfg_scale, "edit": arch.is_edit,
                           "unblur": bool(self.client.models.for_arch(arch).find_control(ControlMode.blur)),
                           "controls": control_catalog(self.client, arch)})
        return result

    async def submit(self, meta, data):
        await self.connect()
        client = self.client
        assert client is not None
        if any(j.state in ("queued", "running") for j in self.jobs.values()):
            raise ValueError("A generation is already in progress")
        style = Styles.list().find(meta["style"])
        upscale = meta.get("upscale")
        if not meta.get("preprocessor") and (not upscale or upscale["refine"]) and (
                not style or style.preferred_checkpoint(client.models.checkpoints) == "not-found"):
            raise ValueError("Style checkpoint is unavailable")
        w, h, c = meta["width"], meta["height"], meta["components"]
        data, layers = split_layers(meta, data)
        if layers and upscale and not (upscale["refine"] and upscale["use_prompt"]):
            raise ValueError("Layer conditioning requires tiled refinement with prompts")
        conditioning = build_conditioning(meta, layers, client, resolve_arch(style, client.models)) if layers else None
        canvas_size = w * h * c
        image = None
        if meta.get("encoding") == "png":
            image = Image.from_bytes(data, "PNG")
        elif canvas_size:
            image = image_from_pixels(data[:canvas_size], w, h, c)
        mask = None
        if selection := meta.get("mask"):
            bounds = Bounds(*selection)
            mask = Mask(bounds, QByteArray(bytes(data[canvas_size:])))
        if meta.get("preprocessor"):
            extent = Extent(w, h)
            bounds = None
            if meta.get("selection"):
                selection = Bounds(*meta["selection"])
                if selection.extent != extent:
                    bounds = Bounds.clamp(Bounds.pad(selection, int(.25 * selection.extent.diagonal), multiple=64), extent)
            work = workflow.prepare_create_control_image(image, ControlMode[meta["preprocessor"]],
                                                         PerformanceSettings(batch_size=1), bounds)
        elif upscale:
            work = prepare_upscale(upscale, image, client.models, self.files, style, meta["prompt"],
                                   meta["negative"], meta["strength"], conditioning)
            extent = work.extent.target
        else:
            work = prepare_work(style, client.models, self.files, w, h, meta["prompt"],
                                meta["negative"], meta["strength"], image, mask,
                                InpaintMode[meta.get("mode", "automatic")], conditioning)
            extent = mask.bounds.extent if mask else Extent(w, h)
        job_id = await client.enqueue(work)
        self.jobs[job_id] = Job(*extent)
        return job_id

    async def listen(self, client):
        try:
            async for msg in client.listen():
                if msg.event == ClientEvent.connected:
                    self.connected.set()
                elif msg.event == ClientEvent.disconnected:
                    self.connected.clear()
                    self.fail_pending("ComfyUI WebSocket disconnected")
                elif job := self.jobs.get(msg.job_id):
                    if msg.event == ClientEvent.progress:
                        job.state, job.progress = "running", min(1, max(0, msg.progress))
                    elif msg.event in (ClientEvent.error, ClientEvent.interrupted):
                        job.fail(msg.error or "Generation interrupted")
                    elif msg.event == ClientEvent.finished:
                        if not msg.images or msg.images[0].extent != Extent(job.width, job.height):
                            job.fail("ComfyUI returned an unexpected image size")
                        else:
                            job.state, job.progress, job.image = "done", 1, msg.images[0]
                    job.touched = monotonic()
        finally:
            self.connected.clear()
            self.fail_pending("ComfyUI listener stopped")

    def fail_pending(self, message):
        for job in self.jobs.values():
            if job.state in ("queued", "running"):
                job.fail(message)

    def expire(self):
        total = 0
        for key, job in reversed(list(self.jobs.items())):
            if job.image is not None:
                if total and total + job.image.size > settings.history_size * 1024**2:
                    del self.jobs[key]
                else:
                    total += job.image.size
        for key, job in list(self.jobs.items()):
            age = monotonic() - job.touched
            if job.state == "error" and age > 300:
                del self.jobs[key]
            elif job.state in ("queued", "running") and age > 1800:
                job.fail("Timed out waiting for ComfyUI")
                job.touched = monotonic()

    async def close(self):
        if self.listener:
            self.listener.cancel()
            with suppress(asyncio.CancelledError):
                await self.listener
            self.listener = None
        if self.client:
            await self.client.disconnect()
            self.client = None
        self.connected.clear()
