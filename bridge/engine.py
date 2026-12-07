import asyncio
from contextlib import suppress
from dataclasses import dataclass, field, replace
from pathlib import Path
from time import monotonic, time

from PyQt5.QtCore import QByteArray, Qt
from PyQt5.QtGui import QBrush, QColor, QImage, QPainter
from ai_diffusion.backend.api import ConditioningInput, ControlInput, FillMode, InpaintMode, InpaintParams, UpscaleInput, WorkflowKind
from ai_diffusion.backend.resources import ControlMode, UpscalerName
from ai_diffusion.backend.client import (ClientEvent, JobInfoOutput, MissingResources, SharedWorkflow, TextOutput,
                                         loras_to_upload, resolve_arch)
from ai_diffusion.backend.comfy_client import ComfyClient, _extract_job_info_output, _extract_text_output
from ai_diffusion.backend import resolution as sizing, workflow
from ai_diffusion.files import File, FileCollection, FileFormat, FileLibrary
from ai_diffusion.image import Bounds, Extent, Image, Mask
from ai_diffusion.settings import PerformanceSettings, settings
from ai_diffusion.style import Styles
from ai_diffusion.model.selection import calc_selection_pre_process, get_selection_modifiers
from ai_diffusion.text import extract_layers
from .conditioning import build_conditioning, control_catalog, layer_mask, split_layers
from .custom_workflows import WorkflowLibrary, describe, import_graph, prepare_graph, streaming_prompt
from .preferences import apply_auto_performance
from .translation import PromptTranslator


MAX_PIXELS = 8 * 1024 * 1024
MAX_UPSCALED_PIXELS = 32 * 1024 * 1024


def performance_settings(resolution):
    return PerformanceSettings(batch_size=1, resolution_multiplier=resolution,
                               max_pixel_count=settings.max_pixel_count, tiled_vae=settings.tiled_vae,
                               dynamic_caching=settings.dynamic_caching)


def checkpoint_icon(arch):
    if arch.is_flux2:
        return "sd-version-flux-2"
    if arch.is_qwen_like:
        return "sd-version-qwen"
    versions = dict(sd15="15", sdxl="xl", sd3="3", flux="flux", flux_k="flux-k", illu="illu",
                    illu_v="illu-v", chroma="chroma", zimage="z-image", anima="anima", ernie="ernie", krea2="krea2")
    return "sd-version-" + versions[arch.name] if arch.name in versions else "warning"


def available_upscalers(models):
    preferred = [m.value for m in (UpscalerName.default, UpscalerName.fast_4x, UpscalerName.quality,
                                    UpscalerName.sharp)]
    omitted = {UpscalerName.fast_2x.value, UpscalerName.fast_3x.value}
    return sorted((m for m in models.upscalers if m not in omitted),
                  key=lambda m: (preferred.index(m) if m in preferred else len(preferred), m))


def generation_style(style, models, editing):
    if editing and style and not resolve_arch(style, models).supports_edit:
        style = Styles.list().find(style.linked_edit_style) if style.linked_edit_style else None
        if style is None or not resolve_arch(style, models).supports_edit:
            raise ValueError("所选风格没有可用的关联编辑风格")
    return style


def full_canvas_plan(canvas, style, models, resolution, refine):
    """Use Krita's sampling and target sizes while bounding the Photoshop pixel transfer."""
    arch = resolve_arch(style, models)
    refine = refine or arch.is_edit
    perf = performance_settings(resolution)
    scaled, _, batch = sizing.prepare_diffusion_input(canvas, None, arch, style, perf, downscale=not refine)
    if max(scaled.initial.pixel_count, scaled.desired.pixel_count) > MAX_PIXELS:
        perf = replace(perf, max_pixel_count=7)
        scaled, _, batch = sizing.prepare_diffusion_input(canvas, None, arch, style, perf, downscale=not refine)
    transfer = scaled.input if refine else scaled.desired
    if max(scaled.initial.pixel_count, scaled.desired.pixel_count, transfer.pixel_count) > MAX_PIXELS or min(transfer) < 1:
        raise ValueError("画布比例或采样尺寸超出整图优化的处理范围")
    return transfer, scaled, batch, perf


def prepare_upscale(options, image, models, files, style, prompt, negative, strength, conditioning=None,
                    seed=None, resolution=1.0):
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
    return workflow.prepare(WorkflowKind.upscale_tiled, image, conditioning, style,
                            workflow.generate_seed() if seed is None else seed,
                            models, files, performance_settings(resolution),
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


def encode_live_preview(image, canvas):
    extent = image.extent
    if extent.longest_side > 1024:
        scaled = extent.scale_keep_aspect(Extent(1024, 1024))
        extent = Extent(max(1, scaled.width), max(1, scaled.height))
        image = Image.scale(image, extent)
    if canvas is None:
        return bytes(image.to_bytes())
    canvas = Image.scale(canvas, extent) if canvas.extent != extent else Image.copy(canvas)
    painter = QPainter(canvas._qimage)
    try:
        painter.setCompositionMode(QPainter.CompositionMode_Multiply)
        painter.setBrush(QBrush(QColor(0, 0, 96, 192), Qt.DiagCrossPattern))
        painter.drawRect(0, 0, canvas.width, canvas.height)
        painter.setCompositionMode(QPainter.CompositionMode_SourceOver)
        painter.drawImage(0, 0, image._qimage)
    finally:
        painter.end()
    return bytes(canvas.to_bytes())


def prepare_work(style, models, files, width, height, prompt, negative, strength, image=None,
                 mask=None, mode=InpaintMode.automatic, conditioning=None, seed=None, resolution=1.0,
                 *, editing=False, prompt_style=None, custom=None, selection_size=None, references=None,
                 live=False, region_size=None, animation_quality=None, history_metadata=None, canvas_plan=None):
    seed = workflow.generate_seed() if seed is None else seed
    arch = resolve_arch(style, models)
    if mask and mode is InpaintMode.automatic:
        mode = workflow.detect_inpaint_mode(Extent(width, height), mask.bounds)
    editing = editing or arch.is_edit
    source = conditioning or ConditioningInput(prompt, negative)
    source.edit_reference = editing
    fast_sampling = live or animation_quality == "fast"
    cond = workflow.prepare_prompts(source, prompt_style or style, seed, arch, ref_layers=references,
                                    inpaint=mode if mask and strength == 1 and not live else None, files=files, is_live=fast_sampling)
    if history_metadata is not None:
        history_metadata.update(cond.metadata)
    kind = WorkflowKind.generate if strength == 1 and not editing else WorkflowKind.refine
    inpaint = None
    if mask:
        kind = WorkflowKind.inpaint if kind is WorkflowKind.generate and not live else WorkflowKind.refine_region
        if live:
            inpaint = InpaintParams(InpaintMode.fill, mask.bounds)
        elif mode is InpaintMode.custom:
            inpaint = InpaintParams(mode, mask.bounds, FillMode.none if editing else FillMode[custom["fill"]])
            inpaint.use_inpaint_model = custom["seamless"]
            inpaint.use_condition_mask = custom["focus"]
        else:
            inpaint = workflow.detect_inpaint(mode, mask.bounds, arch, cond.conditioning, strength)
        if selection_size:
            mods = get_selection_modifiers(arch, mode, strength)
            inpaint = calc_selection_pre_process(inpaint, Bounds(0, 0, *selection_size), mods)
        elif region_size and not live:
            mods = get_selection_modifiers(arch, mode, strength)
            inpaint = calc_selection_pre_process(inpaint, None, mods)
        elif live and region_size:
            free = mask.bounds.extent - region_size
            inpaint.grow = max(8,min(128,free.shortest_side//2))
            inpaint.feather = inpaint.grow//2
            inpaint.blend = max(inpaint.feather//2,15)
    if kind is WorkflowKind.refine and image is None:
        raise ValueError("Refine needs canvas pixels")
    canvas = image if image is not None else Extent(width, height)
    perf = performance_settings(resolution)
    if canvas_plan:
        size, scaled, batch, planned_perf = canvas_plan
        if (width, height) != size:
            raise ValueError("整图输入尺寸与当前风格或性能设置不一致，请重新生成")
        if kind is WorkflowKind.generate:
            canvas, perf = scaled.target, planned_perf
        else:
            # The upload is already at the planned input size. Don't apply the resolution multiplier twice.
            perf = replace(planned_perf, resolution_multiplier=1, max_pixel_count=0)
    work = workflow.prepare(kind, canvas, cond.conditioning, style, seed, models, files, perf,
                            strength=strength, loras=cond.loras,
                            mask=mask, inpaint=inpaint, is_live=fast_sampling)
    if canvas_plan and kind is WorkflowKind.refine:
        workflow.downscale_all_control_images(work.conditioning, work.images.extent.desired, scaled.desired)
        work.images.extent = scaled.as_input
        work.images.initial_image = image
        work.batch_count = batch
    return work


class PhotoshopComfyClient(ComfyClient):
    def __init__(self, url):
        super().__init__(url)
        self.submission_lock = asyncio.Lock()
        self.local_ids = set()
        self.translation = PromptTranslator()

    async def enqueue(self, work, front=False):
        key = await super().enqueue(work, front)
        self.local_ids.add(key)
        return key

    async def _run_job(self, job):
        # Upload and acknowledge a prompt before processing a racing cancellation.
        async with self.submission_lock:
            if job.id in self.local_ids:
                self.local_ids.remove(job.id)
                await super()._run_job(job)

    async def _start_job(self, job_id):
        job = await super()._start_job(job_id)
        if job:
            await self._report(ClientEvent.progress, job_id, 0)
        return job

    async def cancel_one(self, key, queued_only=False):
        async with self.submission_lock:
            if key in self.local_ids:
                self.local_ids.remove(key)
                self._queue.remove_if(lambda job: job.id == key)
                return True
            waiting, active = self._waiting_job.peek(), self._active_job
            if queued_only and active and active.id == key:
                return False
            if not ((waiting and waiting.id == key) or (active and active.id == key)):
                return False
            if queued_only:
                await self._post("queue", {"delete": [key]})
                queue = await self._get("queue")
                if any(row[1] == key for row in queue["queue_running"] + queue["queue_pending"]):
                    return False
                if (await self._get("history/" + key)).get(key):
                    return False
            else:
                reply = await self._post(f"api/jobs/{key}/cancel", {})
                if not isinstance(reply, dict) or type(reply.get("cancelled")) is not bool:
                    raise ValueError("ComfyUI did not acknowledge targeted cancellation")
                if not reply["cancelled"]:
                    return False
            waiting = self._waiting_job.peek()
            if waiting and waiting.id == key:
                self._waiting_job.clear()
            return True

    async def upload_loras(self, work, local_job_id):
        # The shared ComfyUI model directories are managed outside this project.
        missing = [file.name for file in loras_to_upload(work, self.models)]
        if missing:
            raise ValueError("LoRAs missing on the server: " + ", ".join(missing))

    async def graph_history(self, key):
        record = (await self._get("history/" + key)).get(key, {})
        images, metadata = [], []
        for node, output in record.get("outputs", {}).items():
            event = {"data":{"node":node, "output":output}}
            images.extend(await self._transfer_result_images(event))
            for extract in (_extract_text_output, _extract_job_info_output):
                if message := extract(key, event):
                    metadata.append(message.result)
        return images, metadata

    async def _post(self, op, data):
        if op == "prompt":
            if any(node["class_type"] == "ETN_KritaOutput" for node in data["prompt"].values()):
                prompt = streaming_prompt(data["prompt"], data["prompt_id"], self.models.node_inputs)
                data = data | {"prompt": prompt}
            missing = sorted({node["class_type"] for node in data["prompt"].values()
                              if node["class_type"] not in self.models.node_inputs})
            if missing:
                raise ValueError("Missing ComfyUI nodes: " + ", ".join(missing))
        return await super()._post(op, data)


@dataclass
class Job:
    width: int
    height: int
    seed: int | None = None
    document: int = 0
    remote_id: str | None = None
    state: str = "queued"
    progress: float = 0
    error: str = ""
    image: Image | None = None
    is_live: bool = False
    live_canvas: Image | None = None
    live_preview: bytes | None = None
    recorded_frame: tuple[tuple, dict] | None = None
    graph_info: dict | None = None
    graph_images: list[Image] = field(default_factory=list)
    metadata: dict = field(default_factory=dict)
    created: float = field(default_factory=time)
    touched: float = field(default_factory=monotonic)

    def fail(self, message):
        self.state, self.error, self.image = "error", message, None
        self.live_canvas = None

    def graph_output(self, output):
        if self.graph_info is None:
            return
        if isinstance(output, TextOutput):
            self.graph_info["text"][output.key] = output._asdict()
        elif isinstance(output, JobInfoOutput):
            self.graph_info.update(offset=list(output.offset), resize_canvas=output.resize_canvas,
                                   batch_mode=output.batch_mode.name)
            if output.name:
                self.graph_info["name"] = output.name


class Engine:
    def __init__(self, url, workflow_folder=None):
        self.url = url
        self.client = None
        self.listener = None
        self.connected = asyncio.Event()
        self.lock = asyncio.Lock()
        self.files = FileLibrary(FileCollection(), FileCollection())
        self.jobs: dict[str, Job] = {}
        self.batches: dict[str, list[str]] = {}
        self.workflows = WorkflowLibrary(workflow_folder or Path(__file__).resolve().parents[1] / ".runtime/data/workflows", {})

    @property
    def has_pending_jobs(self):
        return any(job.state in ("queued", "running") for job in self.jobs.values())

    async def connect(self, url=None):
        async with self.lock:
            target = url or self.url
            changing = target != self.url
            if changing and self.has_pending_jobs:
                raise ValueError("请等待队列中的任务结束再切换服务器")
            if not changing and self.client and self.connected.is_set():
                return

            client = PhotoshopComfyClient(target)
            # Keep the current connection until the replacement has supplied its model catalog.
            settings.check_server_resources = False
            try:
                await client.connect()
                async for _ in client.discover_models(refresh=False):
                    pass
            except BaseException as exc:
                await client.disconnect()
                if isinstance(exc, MissingResources):
                    raise ValueError(str(exc.missing)) from exc
                raise

            await self.close()
            self.workflows.published.clear()
            self.client = client
            self.listener = asyncio.create_task(self.listen(client))
            try:
                await asyncio.wait_for(self.connected.wait(), 15)
            except BaseException:
                await self.close()
                raise
            self.reload_loras()
            apply_auto_performance(client.device_info)
            self.url = target

    def reload_loras(self):
        self.files = FileLibrary(FileCollection(), FileCollection())
        self.files.loras.extend([File.remote(x, FileFormat.lora) for x in self.client.models.loras])

    def styles(self):
        if not self.client:
            return []
        result = []
        for style in Styles.list():
            cp = style.preferred_checkpoint(self.client.models.checkpoints)
            if cp == "not-found":
                continue
            sampling = workflow.sampling_from_style(style, 1.0, False)
            live_sampling = workflow.sampling_from_style(style, 1.0, True)
            def strength_points(live):
                minimum, maximum = style.get_steps(is_live=live)
                return [workflow.snap_to_percent(*workflow.apply_strength(n / 100, maximum, minimum), maximum)
                        for n in range(1, 101)]
            arch = resolve_arch(style, self.client.models)
            result.append({"id": style.filename, "name": style.name, "checkpoint": cp, "icon": checkpoint_icon(arch),
                           "builtin": Styles.list().is_builtin(style),
                           "sampler": sampling.sampler, "scheduler": sampling.scheduler,
                           "live_sampling": {"sampler": live_sampling.sampler, "scheduler": live_sampling.scheduler,
                                             "steps": live_sampling.total_steps, "cfg": live_sampling.cfg_scale, "snap": strength_points(True)},
                           "snap": strength_points(False),
                           "steps": sampling.total_steps, "cfg": sampling.cfg_scale, "edit": arch.is_edit,
                           "edit_style": (style.filename if arch.supports_edit else style.linked_edit_style),
                           "supports_edit": arch.supports_edit, "can_focus": arch.name == "sd15" or arch.is_sdxl_like,
                           "can_seamless": arch.is_sdxl_like or arch.has_controlnet_inpaint,
                           "unblur": bool(self.client.models.for_arch(arch).find_control(ControlMode.blur)),
                           "controls": control_catalog(self.client, arch)})
        available = {entry["id"] for entry in result if entry["supports_edit"]}
        for entry in result:
            if entry["edit_style"] not in available:
                entry["edit_style"] = ""
        return result

    async def submit(self, meta, data):
        await self.connect()
        client = self.client
        assert client is not None
        resolution = meta.get("resolution", 1.0)
        seed = meta.get("seed")
        if seed is None:
            seed = workflow.generate_seed()
        style = Styles.list().find(meta["style"])
        prompt_style = style
        upscale = meta.get("upscale")
        spec = meta.get("workflow")
        editing = meta.get("editing", False)
        style = generation_style(style, client.models, editing)
        if not spec and not meta.get("preprocessor") and (not upscale or upscale["refine"]) and (
                not style or style.preferred_checkpoint(client.models.checkpoints) == "not-found"):
            raise ValueError("Style checkpoint is unavailable")
        w, h, c = meta["width"], meta["height"], meta["components"]
        canvas = meta.get("canvas")
        canvas_plan = (full_canvas_plan(Extent(*canvas), style, client.models, resolution,
                                        meta["strength"] < 1 or editing) if canvas else None)
        data, layers = split_layers(meta, data)
        if layers and upscale and not (upscale["refine"] and upscale["use_prompt"]):
            raise ValueError("Layer conditioning requires tiled refinement with prompts")
        original_prompt, original_negative = meta["prompt"], meta["negative"]
        translated_prompts = {}
        language = meta.get("prompt_language", "")
        async def translate_root():
            nonlocal meta
            meta = dict(meta)
            for key, label in (("prompt", "prompt_translated"), ("negative", "negative_prompt_translated")):
                translated = await client.translation.translate(client, meta[key], language)
                if translated != meta[key]:
                    translated_prompts[label] = translated
                    meta[key] = translated
        if language and not spec and not meta.get("preprocessor") and (not upscale or upscale["use_prompt"]):
            await translate_root()
            translated_layers = []
            translated_regions = {}
            original_regions = {}
            for layer, payload in layers:
                if layer["kind"] == "region":
                    text = await client.translation.translate(client, layer["prompt"], language)
                    if text != layer["prompt"]:
                        key = str(layer["layer"])
                        original_regions[key] = layer["prompt"]
                        translated_regions[key] = text
                        layer = layer | {"prompt": text}
                translated_layers.append((layer, payload))
            layers = translated_layers
            if translated_regions:
                translated_prompts["region_prompts_original"] = original_regions
                translated_prompts["region_prompts_translated"] = translated_regions
        named = {}
        conditioning = build_conditioning(meta, layers, client, resolve_arch(style, client.models), named) if layers and not spec else None
        references = {}
        if conditioning is not None and not upscale:
            conditioning.edit_reference = editing or resolve_arch(style, client.models).is_edit
            for region in [None, *conditioning.regions]:
                links = extract_layers(conditioning, region)
                controls = region.control if region else conditioning.control
                for name in links:
                    if name not in named:
                        raise ValueError(f"找不到引用的图层：{name}")
                    controls.append(named[name])
                references.update(links)
        canvas_size = w * h * c
        image = None
        if meta.get("encoding") == "png":
            image = Image.from_bytes(data, "PNG")
        elif canvas_size:
            image = image_from_pixels(data[:canvas_size], w, h, c)
        mask = None
        region_size = None
        if selection := meta.get("mask"):
            bounds = Bounds(*selection)
            coverage = bytes(data[canvas_size:])
            if not (spec and bounds == Bounds(0,0,w,h) and coverage.count(255) == len(coverage)):
                mask = Mask(bounds, QByteArray(coverage))
        elif region := meta.get("live_region") or meta.get("generation_region"):
            item = next(((part,payload) for part,payload in layers if part["kind"]=="region" and part["layer"]==region),None)
            if item is None:
                raise ValueError("找不到当前区域的图层蒙版")
            part,payload = item
            bounds, alpha = layer_mask(part,payload,Extent(w,h))
            mask = alpha.to_mask(Bounds(0,0,w,h))
            region_size = bounds.extent
        works = []
        prompt_history = []
        if spec:
            source = spec["graph"] if spec.get("source")=="document" else self.workflows.read(spec["id"], spec.get("source","local"))
            graph = import_graph(source, client.models.node_inputs)
            if language:
                description=describe(graph)
                if description["style_prompt"]:
                    await translate_root()
                values=spec.get("params",{})
                if not isinstance(values,dict):
                    raise ValueError("工作流参数格式无效")
                replacements={}
                originals={}
                for parameter in description["parameters"]:
                    if parameter["kind"] in ("prompt_positive","prompt_negative"):
                        key=parameter["name"]
                        text=values.get(key,parameter["default"])
                        if isinstance(text,str):
                            translated=await client.translation.translate(client,text,language)
                            if translated!=text:
                                originals[key]=text
                                replacements[key]=translated
                if replacements:
                    translated_prompts["workflow_prompts_original"]=originals
                    translated_prompts["workflow_prompts_translated"]=replacements
                    spec=spec | {"params":values | replacements}
            bindings = {}
            for item, payload in layers:
                kind = item["kind"]
                if kind == "mask_layer":
                    _, layer = layer_mask(item | {"x":0,"y":0}, payload, Extent(w,h))
                elif item.get("encoding") == "png":
                    layer = Image.from_bytes(payload, "PNG")
                else:
                    layer = image_from_pixels(payload,w,h,item["components"])
                bindings.setdefault((item["name"], kind), []).append(layer)
            for offset in range(meta.get("batches",1)):
                works.append(prepare_graph(graph, spec, meta, image, mask, bindings.copy(), client.models, seed+offset))
            extent = works[0].extent.target
        elif meta.get("preprocessor"):
            extent = Extent(w, h)
            bounds = None
            if meta.get("selection"):
                selection = Bounds(*meta["selection"])
                if selection.extent != extent:
                    bounds = Bounds.clamp(Bounds.pad(selection, int(.25 * selection.extent.diagonal), multiple=64), extent)
            work = workflow.prepare_create_control_image(image, ControlMode[meta["preprocessor"]],
                                                         performance_settings(resolution), bounds)
            works.append(work)
        elif upscale:
            work = prepare_upscale(upscale, image, client.models, self.files, style, meta["prompt"],
                                   meta["negative"], meta["strength"], conditioning, seed, resolution)
            works.append(work)
            extent = work.extent.target
        else:
            requested = meta.get("batches", 1)
            offset = 0
            while offset < requested:
                prompt_history.append({})
                work = prepare_work(style, client.models, self.files, w, h, meta["prompt"],
                                          meta["negative"], meta["strength"], image, mask,
                                          InpaintMode[meta.get("mode", "automatic")], conditioning,
                                          seed + offset, resolution, editing=editing, prompt_style=prompt_style,
                                          custom=meta.get("custom"), selection_size=meta.get("selection_size"),
                                          references=references, live=meta.get("live", False), region_size=region_size,
                                          animation_quality=meta.get("animation_quality"),history_metadata=prompt_history[-1],
                                          canvas_plan=canvas_plan)
                can_batch = work.kind is WorkflowKind.generate and not meta.get("live") and not conditioning
                # Dynamic prompt alternatives and fixed seeds are evaluated independently.
                style_text = prompt_style.style_prompt.replace("{prompt}","")
                if can_batch and meta.get("seed") is None and not any(
                    token in text for token in ("{", "}")
                    for text in (meta["prompt"], meta["negative"], style_text, prompt_style.negative_prompt)
                ):
                    extent_limit = Extent.largest(work.images.extent.initial, work.images.extent.desired)
                    work.batch_count = min(requested - offset,
                                           sizing.compute_batch_size(extent_limit, 512, settings.batch_size))
                works.append(work)
                offset += work.batch_count
            extent = mask.bounds.extent if mask else works[0].extent.target
        document = meta.get("document", 0)
        for key in meta.get("replace", []):
            prior = self.jobs.get(key)
            if prior and prior.state == "queued" and prior.document == document:
                await self.cancel_job(key, queued_only=True)
        keys = []
        live_canvas = image if meta.get("live") else None
        if live_canvas is not None and mask is not None and mask.bounds.extent != live_canvas.extent:
            live_canvas = Image.crop(live_canvas, mask.bounds)
        for index,work in enumerate(works):
            key = await client.enqueue(work, front=meta.get("front", False))
            info = dict(prompt=original_prompt, negative_prompt=original_negative, strength=meta["strength"],
                        style=meta["style"])
            if region := meta.get("generation_region"):
                info["region"] = region
            if prompt_history:
                info.update(prompt_history[index])
            if work.models:
                info.update(checkpoint=work.models.checkpoint, loras=[dict(name=l.name,weight=l.strength) for l in work.models.loras])
            if work.sampling:
                info.update(sampler=work.sampling.sampler, steps=work.sampling.total_steps, guidance=work.sampling.cfg_scale)
            if spec:
                info.update(spec.get("params",{}) | translated_prompts.get("workflow_prompts_original",{}))
                if work.custom_workflow and any(
                    field in translated_prompts for field in ("prompt_translated","negative_prompt_translated")
                ):
                    info["prompt_final"] = work.custom_workflow.positive_evaluated
                    info["negative_prompt_final"] = work.custom_workflow.negative_evaluated
            info.update(translated_prompts)
            if "prompt_translated" in translated_prompts:
                info["prompt"] = original_prompt
            if "negative_prompt_translated" in translated_prompts:
                info["negative_prompt"] = original_negative
            batch_ids = [key] + [f"{key}:{i}" for i in range(1,work.batch_count)]
            if len(batch_ids)>1:
                self.batches[key] = batch_ids
            for i,job_id in enumerate(batch_ids):
                self.jobs[job_id] = Job(*extent, seed=work.sampling.seed if work.sampling else None, document=document,
                                         remote_id=key, live_canvas=live_canvas, is_live=bool(meta.get("live")),
                                         metadata=info | ({"batch_index":i} if len(batch_ids)>1 else {}))
                if spec:
                    self.jobs[job_id].graph_info = dict(name=spec["id"], offset=list(work.inpaint.target_bounds.offset),
                                                        resize_canvas=False, batch_mode="default", text={})
            keys.extend(batch_ids)
        return keys

    async def cancel_job(self, key, queued_only=False):
        job = self.jobs[key]
        if job.state not in ("queued", "running"):
            return False
        if not self.client:
            raise ValueError("ComfyUI is disconnected")
        remote = job.remote_id or key
        cancelled = await self.client.cancel_one(remote, queued_only)
        if cancelled:
            for member in self.batches.pop(remote,[key]):
                item = self.jobs.get(member)
                if item and item.state != "done":
                    item.state, item.error, item.touched = "cancelled", "", monotonic()
                    item.live_canvas = None
        return cancelled

    def update_batch(self, msg, ids):
        if msg.event not in (ClientEvent.progress, ClientEvent.finished, ClientEvent.error, ClientEvent.interrupted):
            return
        if msg.event is not ClientEvent.progress:
            self.batches.pop(msg.job_id,None)
        for index,key in enumerate(ids):
            item = self.jobs.get(key)
            if item is None or item.state not in ("queued", "running"):
                continue
            if msg.event is ClientEvent.progress:
                item.state, item.progress = "running", min(1, max(0, msg.progress))
            elif msg.event is ClientEvent.finished and msg.images and index<len(msg.images) and msg.images[index].extent==Extent(item.width,item.height):
                item.state, item.progress, item.image = "done", 1, msg.images[index]
            else:
                item.fail(msg.error or "ComfyUI 未返回完整批次图像")
            item.touched = monotonic()

    async def listen(self, client):
        try:
            async for msg in client.listen():
                if msg.event == ClientEvent.connected:
                    self.connected.set()
                elif msg.event == ClientEvent.disconnected:
                    self.connected.clear()
                    self.fail_pending("ComfyUI WebSocket disconnected")
                elif msg.event == ClientEvent.published and isinstance(msg.result, SharedWorkflow):
                    self.workflows.published[msg.result.publisher] = msg.result.workflow
                elif group := self.batches.get(msg.job_id):
                    self.update_batch(msg,group)
                elif job := self.jobs.get(msg.job_id):
                    if job.state not in ("queued", "running"):
                        continue
                    if msg.event == ClientEvent.progress:
                        job.state, job.progress = "running", min(1, max(0, msg.progress))
                    elif msg.event in (ClientEvent.error, ClientEvent.interrupted):
                        job.fail(msg.error or "Generation interrupted")
                    elif msg.event == ClientEvent.output and job.graph_info is not None:
                        job.graph_output(msg.result)
                    elif msg.event == ClientEvent.finished:
                        if job.graph_info is not None:
                            job.graph_images = list(msg.images or [])
                            if not job.graph_images and not job.graph_info["text"]:
                                try:
                                    job.graph_images, metadata = await client.graph_history(msg.job_id)
                                    for output in metadata:
                                        job.graph_output(output)
                                except Exception as exc:
                                    job.fail(str(exc))
                                    continue
                            if job.graph_images:
                                job.image = job.graph_images[0]
                                job.width, job.height = job.image.extent
                            elif not job.graph_info["text"]:
                                job.fail("工作流没有返回图像或文本")
                                continue
                            job.state, job.progress = "done", 1
                        elif not msg.images or msg.images[0].extent != Extent(job.width, job.height):
                            job.fail("ComfyUI returned an unexpected image size")
                        else:
                            job.state, job.progress, job.image = "done", 1, msg.images[0]
                    job.touched = monotonic()
        finally:
            self.connected.clear()
            self.fail_pending("ComfyUI listener stopped")

    def fail_pending(self, message):
        self.batches.clear()
        for job in self.jobs.values():
            if job.state in ("queued", "running"):
                job.fail(message)

    @staticmethod
    def retained_bytes(job):
        if job.image is None:
            return 0
        result = sum(i.size for i in job.graph_images) if job.graph_images else job.image.size
        return result + (len(job.live_preview) if job.live_preview else job.live_canvas.size if job.live_canvas else 0)

    @property
    def history_bytes(self):
        return sum(self.retained_bytes(job) for job in self.jobs.values())

    def expire(self):
        total = 0
        for key, job in reversed(list(self.jobs.items())):
            if job.image is not None:
                size = self.retained_bytes(job)
                if total and total + size > settings.history_size * 1024**2:
                    del self.jobs[key]
                else:
                    total += size
        for key, job in list(self.jobs.items()):
            age = monotonic() - job.touched
            if (job.state in ("error", "cancelled") or (job.state == "done" and job.image is None)) and age > 300:
                del self.jobs[key]
            elif job.state == "running" and age > 1800:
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
