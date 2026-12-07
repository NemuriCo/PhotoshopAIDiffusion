import argparse
import asyncio
import json
import logging
import math
import os
import re
import struct
from contextlib import suppress
from pathlib import Path
from tempfile import SpooledTemporaryFile
from time import monotonic

from aiohttp import web
from PyQt5.QtCore import QCoreApplication

from .engine import (
    Engine, MAX_PIXELS, MAX_UPSCALED_PIXELS, available_upscalers, checkpoint_icon,
    encode_live_preview, full_canvas_plan, generation_style, image_from_pixels, result_pixels,
)
from .recording import save_frame
from .animation import keyframes, scan_keyframes
from . import custom_workflows, diagnostics, history, preferences, tags
from .style_editor import describe, update_style
from .conditioning import MAX_LAYER_BYTES, segmentation_image, split_layers
from ai_diffusion.style import SamplerPresets, Styles
from ai_diffusion.settings import settings
from ai_diffusion.backend.api import InpaintContext, InpaintMode, WorkflowKind
from ai_diffusion.backend.client import resolve_arch
from ai_diffusion.model.selection import get_selection_modifiers
from ai_diffusion.backend.resources import ControlMode
from ai_diffusion.backend.resolution import compute_bounds
from ai_diffusion.image import Bounds, Extent, Image

MAX_HEADER = 65536
MAX_BODY = 5 * MAX_PIXELS + MAX_HEADER + 4 + MAX_LAYER_BYTES
MAX_ANIMATION_SNAPSHOT = 128 * 1024**2
IDLE_TIMEOUT = 10 * 60
BRIDGE_VERSION = json.loads((Path(__file__).resolve().parents[1] / "plugin/manifest.json").read_bytes())["version"]


class BridgeActivity:
    def __init__(self):
        self.last_used = monotonic()
        self.requests = 0
        self.stopping = False
        self.stop_response_sent = asyncio.Event()
        self.site: web.TCPSite | None = None


ACTIVITY = web.AppKey("bridge_activity", BridgeActivity)


def selection_bounds(value, width, height):
    if not isinstance(value, list) or len(value) != 4 or any(type(n) is not int for n in value):
        raise ValueError("Invalid selection rectangle")
    x, y, w, h = value
    if min(x, y) < 0 or min(w, h) < 1 or x+w > width or y+h > height:
        raise ValueError("Selection outside the image")
    return Bounds(x, y, w, h)


def fit_capture_bounds(required: Bounds, preferred: Bounds):
    """Keep every required pixel and reduce the surrounding margins to fit the transfer budget."""
    if required.extent.pixel_count > MAX_PIXELS:
        raise ValueError(f"重绘范围 {required.width} × {required.height} 超过像素上限，请缩小重绘范围")
    preferred = Bounds.expand(preferred, required)
    if preferred.extent.pixel_count <= MAX_PIXELS:
        return preferred

    left = required.x - preferred.x
    top = required.y - preferred.y
    right = preferred.x + preferred.width - required.x - required.width
    bottom = preferred.y + preferred.height - required.y - required.height
    steps = max(left, top, right, bottom)

    def with_margins(step):
        l, t, r, b = (margin * step // steps for margin in (left, top, right, bottom))
        return Bounds(required.x - l, required.y - t, required.width + l + r, required.height + t + b)

    low, high = 0, steps
    while low + 1 < high:
        mid = (low + high) // 2
        if with_margins(mid).extent.pixel_count <= MAX_PIXELS:
            low = mid
        else:
            high = mid
    return with_margins(low)


def full_canvas_extent(size):
    if not isinstance(size, list) or len(size) != 2 or any(type(n) is not int or not 1 <= n <= 16383 for n in size):
        raise ValueError("整图结果的宽高须在 1 到 16383 像素之间")
    extent = Extent(*size)
    if not MAX_PIXELS < extent.pixel_count <= MAX_UPSCALED_PIXELS:
        raise ValueError("整图结果超过像素上限或不需要缩放传输")
    return extent


def unpack(body):
    if len(body) < 4:
        raise ValueError("Missing generation header")
    size, = struct.unpack_from(">I", body)
    if not 0 < size <= MAX_HEADER or len(body) < size + 4:
        raise ValueError("Invalid generation header length")
    meta = json.loads(body[4:4 + size])
    pixels = memoryview(body)[4 + size:]
    if not isinstance(meta, dict):
        raise ValueError("Expected generation settings")
    for key in ("prompt", "negative", "style"):
        if not isinstance(meta.get(key), str):
            raise ValueError(f"Invalid {key}")
    if meta.get("prompt_language", "") not in ("", "zh"):
        raise ValueError("不支持的提示词语言")
    w, h, c = (meta.get(k) for k in ("width", "height", "components"))
    if any(type(n) is not int for n in (w, h, c)) or min(w, h) < 1 or w*h > MAX_PIXELS:
        raise ValueError("Invalid image extent or pixel budget exceeded")
    strength = meta.get("strength")
    if type(strength) not in (float, int) or not math.isfinite(strength) or not 0 < strength <= 1:
        raise ValueError("Strength must be between 0 and 100 percent (exclusive of zero)")
    if meta.get("mode", "automatic") not in InpaintMode.__members__:
        raise ValueError("Unknown inpaint mode")
    editing = meta.get("editing", False)
    live = meta.get("live", False)
    graph = meta.get("workflow")
    if graph is not None and (
            not isinstance(graph, dict) or not isinstance(graph.get("id"), str)
            or not isinstance(graph.get("revision"), str) or graph.get("source", "local") not in ("remote","local","document")
            or editing or live or meta.get("upscale") or meta.get("preprocessor") or meta.get("animation_quality")
            or meta.get("mode", "automatic") != "automatic"):
        raise ValueError("无效的自定义工作流设置")
    if graph and graph.get("source") == "document":
        length = meta.get("graph_bytes")
        if type(length) is not int or not 0 < length <= len(pixels):
            raise ValueError("缺少文档内的工作流")
        graph["graph"] = json.loads(bytes(pixels[:length]))
        pixels = pixels[length:]
    elif "graph_bytes" in meta:
        raise ValueError("仅文档工作流可携带内嵌图")
    quality = meta.get("animation_quality")
    if quality is not None and (quality not in ("fast", "quality") or live or
            meta.get("upscale") or meta.get("preprocessor") or meta.get("mask") is not None or
            meta.get("mode", "automatic") != "automatic" or meta.get("batches", 1) != 1):
        raise ValueError("动画帧需要整幅画布和有效的采样质量")
    region = meta.get("live_region")
    if region is not None and (not live or type(region) is not int or region <= 0 or meta.get("mask")):
        raise ValueError("无效的实时区域")
    generation_region = meta.get("generation_region")
    if generation_region is not None and (type(generation_region) is not int or generation_region <= 0 or
            live or graph or quality or meta.get("upscale") or meta.get("preprocessor") or meta.get("mask") or
            meta.get("mode") != "add_object"):
        raise ValueError("无效的区域生成参数")
    if type(live) is not bool or (live and (meta.get("upscale") or meta.get("preprocessor")
            or meta.get("batches", 1) != 1 or meta.get("seed") is None or meta.get("replace")
            or meta.get("mode", "automatic") not in ("fill", "automatic"))):
        raise ValueError("无效的实时预览参数")
    if type(editing) is not bool or (editing and (meta.get("upscale") or meta.get("preprocessor"))):
        raise ValueError("无效的编辑模式")
    if meta.get("mode") == "custom":
        custom = meta.get("custom")
        if (meta.get("mask") is None or not isinstance(custom, dict) or
                custom.get("fill") not in ("none","neutral","blur","border","inpaint") or
                any(type(custom.get(k)) is not bool for k in ("seamless","focus"))):
            raise ValueError("无效的自定义重绘设置")
    if "selection_size" in meta:
        size = meta["selection_size"]
        if (not isinstance(size, list) or len(size) != 2 or
                any(type(n) is not int or not 1 <= n <= 300000 for n in size) or not meta.get("mask")):
            raise ValueError("无效的原选区尺寸")
    upscale = meta.get("upscale")
    preprocessor = meta.get("preprocessor")
    batches, seed, resolution = meta.get("batches", 1), meta.get("seed"), meta.get("resolution", 1.0)
    if type(batches) is not int or not 1 <= batches <= (1 if upscale or preprocessor else 10):
        raise ValueError("Invalid batch count")
    if seed is not None and (type(seed) is not int or not 0 <= seed < 2**32):
        raise ValueError("Invalid seed")
    if type(resolution) not in (int, float) or not .3 <= resolution <= 1.5:
        raise ValueError("Invalid resolution multiplier")
    if "canvas" in meta:
        full_canvas_extent(meta["canvas"])
        if (live or graph or quality or upscale or preprocessor or region or generation_region or meta.get("mask")
                or meta.get("mode", "automatic") != "automatic"):
            raise ValueError("缩放传输只适用于普通整图生成与优化")
    if type(meta.get("document", 0)) is not int or type(meta.get("front", False)) is not bool:
        raise ValueError("Invalid queue settings")
    replace = meta.get("replace", [])
    if not isinstance(replace, list) or not all(isinstance(key, str) for key in replace):
        raise ValueError("Invalid replacement queue")
    if preprocessor is not None:
        mode = ControlMode.__members__.get(preprocessor) if isinstance(preprocessor, str) else None
        if not mode or not mode.has_preprocessor or upscale or meta.get("layers") or meta.get("mask"):
            raise ValueError("Invalid control preprocessing operation")
        if meta.get("selection") is not None:
            selection_bounds(meta["selection"], w, h)
    if upscale is not None:
        if not isinstance(upscale, dict) or meta.get("mask") is not None:
            raise ValueError("Upscaling requires the whole canvas")
        factor, overlap, guidance = (upscale.get(k) for k in ("factor", "overlap", "guidance"))
        if type(factor) not in (int, float) or not 1 <= factor <= 4:
            raise ValueError("Upscale factor must be 1–4")
        if (Extent(w, h) * factor).pixel_count > MAX_UPSCALED_PIXELS:
            raise ValueError("Upscale target exceeds 32 Mi pixels")
        if (not isinstance(upscale.get("model"), str) or type(upscale.get("refine")) is not bool
                or type(upscale.get("use_prompt")) is not bool or type(overlap) is not int
                or not -1 <= overlap <= 128 or type(guidance) not in (float, int) or not 0 <= guidance <= 1):
            raise ValueError("Invalid upscale settings")
    full_payload = pixels
    pixels, _ = split_layers(meta, pixels)
    if meta.get("encoding") == "png":
        # Inspect IHDR before letting Qt allocate a decoded image.
        if (len(pixels) < 33 or bytes(pixels[:8]) != b"\x89PNG\r\n\x1a\n"
                or bytes(pixels[12:16]) != b"IHDR" or struct.unpack_from(">II", pixels, 16) != (w, h)
                or pixels[24] != 8 or c != 0 or (strength == 1 and not (upscale or preprocessor or editing or region or generation_region or graph)) or meta.get("mask") is not None):
            raise ValueError("Invalid PNG canvas")
    elif meta.get("mask") is not None:
        rect = selection_bounds(meta["mask"], w, h)
        if c not in (3, 4) or len(pixels) != w*h*c + rect.width*rect.height:
            raise ValueError("Invalid canvas or selection mask data")
    elif strength == 1 and not (upscale or preprocessor or editing or region or generation_region or graph):
        if c or pixels:
            raise ValueError("Generate expects dimensions only")
    elif c not in (3, 4) or len(pixels) != w*h*c:
        raise ValueError("Refine expects tightly packed RGB or RGBA pixels")
    return meta, full_payload


@web.middleware
async def local_api(request, handler):
    # Browser forms cannot submit this header. Never opt into cross-origin browser access.
    local_host = request.host.split(":")[0] == "127.0.0.1" or request.host.lower() == "localhost:7823"
    if request.headers.get("X-Photoshop-AI") != "1" or not local_host:
        raise web.HTTPForbidden(text="Local plugin requests only")
    try:
        return await handler(request)
    except web.HTTPException:
        raise
    except (ValueError, KeyError, UnicodeError) as exc:
        return web.json_response({"error": str(exc)}, status=400)
    except Exception as exc:
        logging.exception("Request failed")
        return web.json_response({"error": str(exc) or type(exc).__name__}, status=502)


def local_comfy_url(value):
    pattern = r"(?:http://)?(?:127\.0\.0\.1|localhost):([0-9]{1,5})/?"
    match = re.fullmatch(pattern, value.strip(), re.IGNORECASE) if isinstance(value, str) else None
    port = int(match[1]) if match else 0
    if not 1 <= port <= 65535 or port == 7823:
        raise ValueError("请输入本机 ComfyUI 的网址，例如 127.0.0.1:8188")
    return f"http://127.0.0.1:{port}"


def application(engine, exchange=None, *, managed_by_comfy=False):
    activity = BridgeActivity()

    @web.middleware
    async def track_activity(request, handler):
        if activity.stopping and request.path != "/health":
            raise web.HTTPServiceUnavailable(text="Bridge 正在停止")
        activity.requests += 1
        try:
            return await handler(request)
        finally:
            activity.requests -= 1
            activity.last_used = monotonic()

    app = web.Application(middlewares=[local_api, track_activity], client_max_size=MAX_BODY + 1)
    app[ACTIVITY] = activity
    recording_lock = asyncio.Lock()
    submission_lock = asyncio.Lock()
    animation_lock = asyncio.Lock()
    exchange = exchange or Path(__file__).resolve().parents[1] / ".runtime/exchange"
    if exchange.resolve() != exchange:
        raise ValueError("Exchange directory must be inside the project")
    exchange.mkdir(exist_ok=True)

    async def health(request):
        return web.json_response({"bridge": BRIDGE_VERSION, "history_storage": settings.history_storage, "upstream": "1.53.0", "comfy": engine.url,
                                  "connected": engine.connected.is_set(), "exchange": str(exchange), "preferences": True,
                                  "historyBytes": engine.history_bytes,
                                  "animation_snapshot_limit": MAX_ANIMATION_SNAPSHOT,
                                  "managed_shutdown": not managed_by_comfy, "managed_by_comfy": managed_by_comfy,
                                  "stopping": activity.stopping},
                                 headers={"Cache-Control": "no-store"})

    async def stop_bridge(request):
        if managed_by_comfy:
            raise web.HTTPConflict(text="此 Bridge 由 ComfyUI 管理，请在 ComfyUI 中重启。")
        if engine.has_pending_jobs or activity.requests > 1:
            raise web.HTTPConflict(text="Bridge 正在处理请求或生成任务，请稍后再试。")
        activity.stopping = True
        message = {"stopping": True}
        if activity.site is not None:
            try:
                await activity.site.stop()
            except Exception:
                activity.stopping = False
                raise
            activity.site = None
            message["listener_closed"] = True
        response = web.json_response(message, headers={"Cache-Control": "no-store"})
        response.force_close()
        try:
            await response.prepare(request)
            await response.write_eof()
        except ConnectionResetError:
            # The authorized request still holds if the panel loses its connection.
            pass
        finally:
            activity.stop_response_sent.set()
        return response

    async def catalog(request):
        target = None
        raw = await request.read()
        if raw:
            payload = json.loads(raw)
            if not isinstance(payload, dict):
                raise ValueError("需要服务器网址")
            target = local_comfy_url(payload.get("server_url"))
            if managed_by_comfy and target != engine.url:
                raise ValueError("请选择启动此 Bridge 的 ComfyUI 地址。")
        async with submission_lock:
            await engine.connect(target)
        styles = Styles.list()
        initial = styles.find(settings.document_defaults.get("style", "")) or styles.default
        return web.json_response({"styles": engine.styles(), "comfy": engine.url, "queue": True, "generation_modes": True, "multi_layer_regions": True, "generation_region": True, "live":True, "recording":True, "animation_sampling":True, "custom_workflows":True, "large_canvas":True,
                                  "recentStyles": settings.recent_styles, "recentStylesCount": settings.recent_styles_count,
                                  "initialStyle": {"id":initial.filename, "name":initial.name,
                                                   "icon":checkpoint_icon(resolve_arch(initial, engine.client.models))},
                                  "promptLines": settings.prompt_line_count, "promptLinesLive": settings.prompt_line_count_live,
                                  "defaultUpscaler": settings.document_defaults.get("upscale_model", ""),
                                  "settings": True,
                                  "performance": {"maxPixels": settings.max_pixel_count, "tiledVae": settings.tiled_vae},
                                  "models": list(engine.client.models.checkpoints),
                                  "loras": list(engine.client.models.loras),
                                  "upscalers": available_upscalers(engine.client.models)})

    async def settings_page(request):
        if request.method == "PUT":
            async with submission_lock:
                device = engine.client.device_info if engine.client else None
                values = preferences.save_preferences(await request.json(), device=device)
        else:
            values = preferences.read_preferences()
        return web.json_response({"values": values, "defaults": preferences.default_preferences(),
                                  "tags": sorted(tags.dictionaries()), "historyBytes": engine.history_bytes})

    async def complete_tags(request):
        prefix = request.query.get("prefix", "")
        if not 2 <= len(prefix) <= 80:
            return web.json_response([])
        return web.json_response(await asyncio.to_thread(tags.complete, prefix))

    async def open_project_folder(request):
        folders = {
            "settings": settings.default_path.parent,
            "styles": settings.default_path.parent / "styles",
            "tags": settings.default_path.parent / "tags",
            "logs": exchange.parent / "logs",
        }
        name = request.match_info["folder"]
        folder = folders.get(name)
        if folder is None or not folder.resolve().is_relative_to(Path(__file__).resolve().parents[1]):
            raise ValueError("插件目录无效")
        if os.name != "nt":
            raise ValueError("当前系统不支持从 Bridge 打开文件夹")
        folder.mkdir(exist_ok=True)
        os.startfile(folder)
        return web.json_response({"opened":True})

    async def model_report(request):
        async with submission_lock:
            await engine.connect()
            if request.query.get("refresh") == "1":
                await engine.client.refresh()
                engine.reload_loras()
            report = diagnostics.describe_models(engine)
            with suppress(Exception):
                stats = await engine.client._get("system_stats", timeout=3)
                report["comfyVersion"] = stats.get("system", {}).get("comfyui_version")
            return web.json_response(report)

    async def translate_prompt(request):
        payload = await request.json()
        if not isinstance(payload, dict) or payload.get("language") != "zh":
            raise ValueError("请选择中文提示词翻译")
        values = [payload.get(key, "") for key in ("prompt", "negative")]
        if any(not isinstance(text, str) or len(text) > 16384 for text in values):
            raise ValueError("提示词长度或格式无效")
        await engine.connect()
        client = engine.client
        prepare = payload.get("prepare") is True
        positive, negative = [await client.translation.translate(client, text, "zh", prepare=prepare) for text in values]
        return web.json_response({"prompt": positive, "negative": negative,
                                  "status": client.translation.status(client)})

    async def translation_status(request):
        await engine.connect()
        return web.json_response(engine.client.translation.status(engine.client))

    async def context(request):
        query = await request.json()
        width, height = query["width"], query["height"]
        if any(type(n) is not int or not 1 <= n <= 300000 for n in (width, height)):
            raise ValueError("Invalid Photoshop canvas")
        strength = query["strength"]
        if type(strength) not in (int, float) or not 0 < strength <= 1:
            raise ValueError("无效的生成强度")
        if query.get("full_canvas") is True:
            extent = full_canvas_extent([width, height])
            resolution, editing, style_id = query.get("resolution", 1.0), query.get("editing", False), query.get("style")
            if (type(resolution) not in (int, float) or not .3 <= resolution <= 1.5 or
                    type(editing) is not bool or not isinstance(style_id, str)):
                raise ValueError("无效的整图采样设置")
            await engine.connect()
            models = engine.client.models
            style = generation_style(Styles.list().find(style_id), models, editing)
            if not style or style.preferred_checkpoint(models.checkpoints) == "not-found":
                raise ValueError("所选风格的模型不可用")
            size, _, _, _ = full_canvas_plan(extent, style, models, resolution, strength < 1 or editing)
            return web.json_response(dict(width=size.width, height=size.height))
        mask = selection_bounds(query["mask"], width, height)
        kind = WorkflowKind.inpaint if strength == 1 and not query.get("editing") else WorkflowKind.refine_region
        extent = Extent(width, height)
        original = mask
        if query.get("plan"):
            mode = InpaintMode[query["mode"]]
            # These modifiers only distinguish exact mask context from ordinary architecture.
            min_size = 256
            if query.get("live"):
                min_size = 512 if query.get("sd15") else 800
            if query.get("region"):
                pad = int(settings.selection_padding / 100 * mask.extent.average_side)
                target = Bounds.clamp(Bounds.pad(mask,pad,min_size=min_size if query.get("live") else 0,
                                              square=bool(query.get("live"))),extent)
                if target.area > MAX_PIXELS:
                    raise ValueError("区域超过像素上限")
                return web.json_response(dict(left=target.x,top=target.y,right=target.x+target.width,bottom=target.y+target.height))
            mods = get_selection_modifiers(InpaintContext.automatic, mode, strength, min_size)
            factor = original.extent.diagonal
            pad = max(int(mods.feather_rel*factor), mods.feather_min_px) + mods.pad_offset_px + int(mods.pad_rel*factor)
            if mods.invert:
                mask = selection_bounds(query["inverse_bounds"], width, height)
            preferred = Bounds.clamp(Bounds.pad(mask,pad,min_size=mods.size_min_px,multiple=mods.multiple),extent)
            mask = fit_capture_bounds(mask, preferred)
        context = mask if query.get("live") else compute_bounds(extent, mask, kind)
        choice = query["context"] if query.get("plan") and mode is InpaintMode.custom else "automatic"
        if choice == "automatic":
            context = fit_capture_bounds(mask, context)
        else:
            if choice == "mask_bounds":
                context = mask
            elif choice == "entire_image":
                context = Bounds.from_extent(extent)
            elif choice == "layer_bounds":
                context = Bounds.expand(selection_bounds(query["layer_bounds"],width,height),mask)
            else:
                raise ValueError("无效的重绘上下文")
            if context.extent.pixel_count > MAX_PIXELS:
                raise ValueError(f"指定的重绘区域 {context.width} × {context.height} 超过像素上限，请改用「自动内容」")
        def rectangle(b):
            return dict(left=b.x, top=b.y, right=b.x+b.width, bottom=b.y+b.height)
        if query.get("plan"):
            return web.json_response(dict(target=rectangle(mask),context=rectangle(context),invert=mods.invert))
        return web.json_response(rectangle(context))

    async def edit_styles(request):
        await engine.connect()
        if request.method == "POST":
            entry = update_style(await request.json(), engine.client.models)
            return web.json_response({"style": entry})
        return web.json_response({"styles": [describe(s) for s in Styles.list()],
                                  "editStyles": [entry["id"] for entry in engine.styles() if entry["supports_edit"]],
                                  "editModels": [name for name in engine.client.models.checkpoints
                                                 if engine.client.models.arch_of(name).supports_edit],
                                  "samplers": SamplerPresets.instance().names(),
                                  "models": list(engine.client.models.checkpoints),
                                  "loras": list(engine.client.models.loras)})

    async def create(request):
        meta, pixels = unpack(await request.read())
        engine.expire()
        async with submission_lock:
            keys = await engine.submit(meta, pixels)
        jobs = [dict(id=key, width=engine.jobs[key].width, height=engine.jobs[key].height,
                     seed=engine.jobs[key].seed) for key in keys]
        return web.json_response(jobs[0] | {"jobs": jobs}, status=202)

    async def segmentation(request):
        meta, payload = unpack(await request.read())
        primary, layers = split_layers(meta, payload)
        if primary:
            raise ValueError("Segmentation expects region masks only")
        image = segmentation_image(Extent(meta["width"], meta["height"]), layers)
        if request.match_info["output"] == "png":
            return web.Response(body=bytes(image.to_bytes()), content_type="image/png")
        return web.Response(body=result_pixels(image), content_type="application/octet-stream")

    async def job(request):
        key = request.match_info["id"]
        item = engine.jobs.get(key)
        if not item:
            raise web.HTTPNotFound(text="Generation expired or unknown")
        if request.method == "DELETE":
            if item.state in ("queued", "running"):
                raise web.HTTPConflict(text="Generation is still running")
            del engine.jobs[key]
            return web.Response(status=204)
        output = request.match_info.get("output")
        if output:
            image = item.image
            if "index" in request.query:
                index = int(request.query["index"])
                if not 0 <= index < len(item.graph_images):
                    raise ValueError("工作流输出索引无效")
                image = item.graph_images[index]
            if image is None:
                raise web.HTTPConflict(text=item.error or "Result not ready")
            if output == "archive":
                data = await asyncio.to_thread(image.to_bytes, settings.history_format)
                return web.Response(body=bytes(data), content_type="application/octet-stream")
            if output == "export":
                data = (await asyncio.to_thread(history.export_image,image,dict(request.query))
                        if settings.multi_threading else history.export_image(image,request.query))
                return web.Response(body=data, content_type="application/octet-stream")
            if output == "graph-png":
                if item.graph_info is None:
                    raise ValueError("需要自定义工作流结果")
                size = Extent(int(request.query["width"]), int(request.query["height"]))
                if min(size) < 1 or size.pixel_count > MAX_UPSCALED_PIXELS:
                    raise ValueError("工作流输出画布尺寸无效")
                canvas = Image.create(size, fill=0)
                from ai_diffusion.image import Point
                canvas.draw_image(image, Point(*item.graph_info["offset"]))
                from PyQt5.QtGui import QColorSpace
                canvas._qimage.setColorSpace(QColorSpace(QColorSpace.SRgb))
                return web.Response(body=bytes(canvas.to_bytes()), content_type="image/png")
            if output == "preview":
                preview = Image.scale(image, image.extent.scale_keep_aspect(thumb))
                return web.Response(body=bytes(preview.to_bytes()), content_type="image/png")
            if output == "live-preview":
                if item.live_preview is None:
                    item.live_preview = await asyncio.to_thread(encode_live_preview, image, item.live_canvas)
                    item.live_canvas = None
                return web.Response(body=item.live_preview, content_type="image/png")
            if output == "live-png":
                width,height = (int(request.query[k]) for k in ("width","height"))
                if width*height > MAX_PIXELS:
                    raise ValueError("画布超过像素上限")
                rect = selection_bounds([int(request.query["x"]),int(request.query["y"]),*item.image.extent],width,height)
                canvas = Image.create(Extent(width,height),fill=0)
                canvas.draw_image(item.image, rect.offset)
                return web.Response(body=bytes(canvas.to_bytes()),content_type="image/png")
            if output in ("placed-pixels", "placed-png"):
                image = await asyncio.to_thread(history.place, image, request.query["placement"])
                output = output.removeprefix("placed-")
            if output == "png":
                from PyQt5.QtGui import QColorSpace
                image = Image.copy(image)
                image._qimage.setColorSpace(QColorSpace(QColorSpace.SRgb))
                return web.Response(body=bytes(image.to_bytes()), content_type="image/png")
            return web.Response(body=result_pixels(image), content_type="application/octet-stream")
        status = {"state": item.state, "progress": item.progress, "error": item.error}
        if item.state=="done":
            status["metadata"]=item.metadata
            status["timestamp"]=int(item.created*1000)
        if item.graph_info is not None:
            status["workflow"] = item.graph_info | {"images": [list(image.extent) for image in item.graph_images]}
        return web.json_response(status)

    async def save_history_image(request):
        job = engine.jobs.get(request.match_info["id"])
        if not job or job.state!="done":
            raise web.HTTPConflict(text="生成结果不可用")
        image=job.image
        if "index" in request.query:
            index=int(request.query["index"])
            if not 0<=index<len(job.graph_images):
                raise ValueError("工作流输出索引无效")
            image=job.graph_images[index]
        if image is None:
            raise ValueError("生成结果没有图像")
        offset = job.graph_info["offset"] if job.graph_info else [int(request.query["x"]), int(request.query["y"])]
        raw = await request.read()
        if settings.multi_threading:
            data = await asyncio.to_thread(history.composite, image, dict(request.query), raw, offset)
        else:
            data = history.composite(image, request.query, raw, offset)
        return web.Response(body=data, content_type="application/octet-stream")

    async def render_history(request):
        output = request.match_info["output"]
        raw = await request.read()
        if settings.multi_threading:
            data = await asyncio.to_thread(history.render, output, dict(request.query), raw)
        else:
            data = history.render(output, request.query, raw)
        return web.Response(body=data, content_type="image/png" if output in ("png","placed-png","graph-png") else "application/octet-stream")

    async def record(request):
        job = engine.jobs.get(request.match_info["id"])
        if not job or job.image is None or not job.is_live or job.state != "done":
            raise web.HTTPConflict(text="实时结果尚不可用")
        data = await request.json()
        source = data.get("source")
        width, height = data.get("width"), data.get("height")
        if (not isinstance(source, str) or not 0 < len(source) <= 32768
                or data.get("document") != job.document or type(data.get("document")) is not int
                or any(type(n) is not int or n < 1 for n in (width, height)) or width * height > MAX_PIXELS):
            raise ValueError("录制文档或画布尺寸无效")
        bounds = selection_bounds([data.get("x"), data.get("y"), *job.image.extent], width, height)
        signature = (source, width, height, bounds)
        async with recording_lock:
            if job.recorded_frame:
                if signature != job.recorded_frame[0]:
                    raise ValueError("同一帧的原文档或坐标已改变")
                return web.json_response(job.recorded_frame[1])
            receipt = await asyncio.to_thread(save_frame, exchange, source, job.image, Extent(width, height), bounds.offset)
            job.recorded_frame = signature, receipt
            return web.json_response(receipt, status=201)

    thumb = Extent(256, 256)
    async def animation_keys(request):
        if request.content_type != "application/octet-stream":
            return web.json_response(await asyncio.to_thread(keyframes, exchange, await request.json()))
        async with animation_lock:
            try:
                size, = struct.unpack(">I", await request.content.readexactly(4))
                if not 1 <= size <= MAX_HEADER:
                    raise ValueError("时间轴请求头长度无效")
                query = json.loads(await request.content.readexactly(size))
            except asyncio.IncompleteReadError as exc:
                raise ValueError("时间轴请求头不完整") from exc
            received = 0
            with SpooledTemporaryFile(max_size=4 * 1024**2, dir=exchange) as snapshot:
                async for chunk in request.content.iter_chunked(1024**2):
                    received += len(chunk)
                    if received > MAX_ANIMATION_SNAPSHOT:
                        raise web.HTTPRequestEntityTooLarge(max_size=MAX_ANIMATION_SNAPSHOT, actual_size=received)
                    snapshot.write(chunk)
                if received < 26:
                    raise ValueError("时间轴快照不完整")
                snapshot.seek(0)
                try:
                    result = await asyncio.to_thread(scan_keyframes, snapshot, query)
                except (AssertionError, EOFError, struct.error) as exc:
                    raise ValueError("无法读取时间轴快照") from exc
            return web.json_response(result)

    async def workflows(request):
        library = engine.workflows
        if request.method == "GET":
            return web.json_response(library.list())
        payload = await request.json()
        if not isinstance(payload, dict):
            raise ValueError("需要工作流设置")
        name = payload.get("id")
        if not isinstance(name, str):
            raise ValueError("需要工作流名称")
        if request.method == "DELETE":
            if payload.get("source", "local") != "local":
                raise ValueError("只能删除已保存到本地的工作流")
            library.remove(name)
            return web.Response(status=204)
        await engine.connect()
        importing = request.path == "/workflows"
        source = (payload.get("graph") if importing or payload.get("source")=="document"
                  else library.read(name, payload.get("source", "local")))
        graph = custom_workflows.import_graph(source, engine.client.models.node_inputs)
        metadata = custom_workflows.describe(graph)
        if importing:
            overwrite = payload.get("overwrite", False)
            if type(overwrite) is not bool:
                raise ValueError("覆盖选项无效")
            name = library.save(name, source, overwrite)
        return web.json_response(metadata | {"id": name, "graph": graph.root})

    async def layer_preview(request):
        width,height,components = (int(request.query[k]) for k in ("w","h","c"))
        if min(width,height)<1 or width*height>MAX_PIXELS or components not in (3,4):
            raise ValueError("目标层预览尺寸无效")
        raw = await request.read()
        if len(raw) != width*height*components:
            raise ValueError("目标层像素数量不匹配")
        image = image_from_pixels(raw,width,height,components)
        if max(width,height)>512:
            image = Image.scale(image,image.extent.scale_keep_aspect(Extent(512,512)))
        return web.Response(body=bytes(image.to_bytes()),content_type="image/png")

    app.router.add_post("/animation/preview", layer_preview)
    app.router.add_post("/animation/keyframes", animation_keys)
    app.router.add_get("/workflows", workflows)
    app.router.add_post("/workflows", workflows)
    app.router.add_delete("/workflows", workflows)
    app.router.add_post("/workflows/describe", workflows)
    app.router.add_post("/jobs/{id}/record", record)
    app.router.add_post("/context", context)
    app.router.add_get("/health", health)
    app.router.add_post("/shutdown", stop_bridge)
    app.router.add_post("/connect", catalog)
    app.router.add_get("/preferences", settings_page)
    app.router.add_put("/preferences", settings_page)
    app.router.add_get("/model-report", model_report)
    app.router.add_post("/translate", translate_prompt)
    app.router.add_get("/translation-status", translation_status)
    app.router.add_get("/prompt-tags", complete_tags)
    app.router.add_post("/project-folder/{folder}", open_project_folder)
    app.router.add_get("/styles", edit_styles)
    app.router.add_post("/styles", edit_styles)
    app.router.add_post("/jobs", create)
    app.router.add_post("/segmentation/{output:png|pixels}", segmentation)
    async def retained(request):
        return web.json_response({"ids": list(engine.jobs), "jobs": {
            key: dict(state=job.state, progress=job.progress, error=job.error)
            for key, job in engine.jobs.items()}})
    async def cancel(request):
        key = request.match_info["id"]
        if key not in engine.jobs:
            raise web.HTTPNotFound(text="Generation expired or unknown")
        return web.json_response({"cancelled": await engine.cancel_job(key, request.query.get("scope") == "queued")})
    app.router.add_post("/jobs/{id}/cancel", cancel)
    app.router.add_get("/jobs", retained)
    app.router.add_get("/jobs/{id}", job)
    app.router.add_delete("/jobs/{id}", job)
    app.router.add_get("/jobs/{id}/{output:preview|pixels|png|placed-pixels|placed-png|live-preview|live-png|graph-png|archive|export}", job)
    app.router.add_post("/jobs/{id}/history-image",save_history_image)
    app.router.add_post("/history/{output:pixels|png|placed-pixels|placed-png|graph-png|history-image|export}",render_history)

    async def lifecycle(app):
        qt = QCoreApplication.instance() or QCoreApplication([])
        async def pump():
            while True:
                qt.processEvents()
                engine.expire()
                await asyncio.sleep(0.015)
        timer = asyncio.create_task(pump())
        yield
        try:
            await engine.close()
        finally:
            timer.cancel()
            with suppress(asyncio.CancelledError):
                await timer
    app.cleanup_ctx.append(lifecycle)
    return app


async def wait_for_idle(activity, engine, timeout):
    while not activity.stopping:
        await asyncio.sleep(min(1, timeout / 4))
        if activity.stopping:
            break
        now = monotonic()
        if activity.requests or engine.has_pending_jobs:
            activity.last_used = now
        elif now - activity.last_used >= timeout:
            return
    await activity.stop_response_sent.wait()


async def serve(engine, *, port=7823, idle_timeout=IDLE_TIMEOUT):
    app = application(engine)
    runner = web.AppRunner(app, handle_signals=True)
    await runner.setup()
    try:
        site = web.TCPSite(runner, "127.0.0.1", port)
        await site.start()
        app[ACTIVITY].site = site
        print(f"Bridge: http://127.0.0.1:{runner.addresses[0][1]} (Ctrl+C 停止)")
        await wait_for_idle(app[ACTIVITY], engine, idle_timeout)
    finally:
        await runner.cleanup()
    print("Bridge 已按请求停止。" if app[ACTIVITY].stopping else "Bridge 空闲超时，正常退出。")


def load_settings():
    settings.language = "zh-cn"
    if settings.default_path.is_file() and settings.default_path.resolve() == settings.default_path:
        settings.load()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--comfy-port", type=int, default=8188)
    args = parser.parse_args()
    if not 1 <= args.comfy_port <= 65535:
        parser.error("ComfyUI port must be 1..65535")
    load_settings()
    try:
        asyncio.run(serve(Engine(f"http://127.0.0.1:{args.comfy_port}")))
    except (KeyboardInterrupt, web.GracefulExit):
        pass


if __name__ == "__main__":
    main()
