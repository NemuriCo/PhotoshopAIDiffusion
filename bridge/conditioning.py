"""Translate Photoshop layer snapshots into v1.53.0 workflow conditioning."""
from copy import copy
from math import isfinite
import struct

from PyQt5.QtCore import QByteArray, Qt
from PyQt5.QtGui import QColor, QImage

from ai_diffusion.backend import workflow
from ai_diffusion.backend.api import ConditioningInput, ControlInput, RegionInput
from ai_diffusion.backend.resources import Arch, ControlMode, ResourceKind, resource_id, search_path
from ai_diffusion.image import BlendMode, Bounds, Extent, Image, Mask
from ai_diffusion.model.control import ControlPresets, _segmentation_colors


MAX_LAYER_BYTES = 128 * 1024**2


def control_catalog(client, arch):
    models = client.models.for_arch(arch)
    result = {}
    for mode in ControlMode:
        if mode.is_internal:
            continue
        if mode.is_ip_adapter:
            supported = arch.supports_edit or bool(client.features.ip_adapter and models.ip_adapter.find(mode))
            if arch in (Arch.illu, Arch.illu_v):
                supported = supported and bool(client.models.resources.get(resource_id(ResourceKind.clip_vision, Arch.illu, "ip_adapter")))
        elif arch.supports_edit:
            supported = mode.can_substitute_instruction(arch)
        else:
            supported = bool(models.find_control(mode))
        reason = ""
        if not supported:
            lookup_arch = Arch.illu if arch is Arch.illu_v else arch
            kinds = (ResourceKind.ip_adapter,) if mode.is_ip_adapter else (
                ResourceKind.controlnet, ResourceKind.model_patch, ResourceKind.lora)
            names = next((paths for kind in kinds if (paths := search_path(kind, lookup_arch, mode))), [])
            reason = f"{arch.value}: " + (", ".join(names) if names else mode.text)
        presets = [ControlPresets.instance().interpolate(mode, arch, i / 4) for i in range(5)]
        result[mode.name] = {"label": mode.text, "supported": supported, "reference": mode.is_ip_adapter,
                             "has_range": (not mode.is_control_net or arch.supports_edit
                                           or models.find_control(mode) == models.control.find(mode, True)),
                             "preprocessor": mode.has_preprocessor, "reason": reason,
                             "presets": [[int(p.strength * 50) / 50, *p.range] for p in presets]}
    return result


def split_layers(meta, payload):
    descriptors = meta.get("layers", [])
    if not isinstance(descriptors, list):
        raise ValueError("Expected a layer list")
    total = 0
    decoded = 0
    sizes = []
    for item in descriptors:
        if not isinstance(item, dict) or type(item.get("layer")) is not int or item["layer"] <= 0:
            raise ValueError("Invalid Photoshop layer ID")
        w, h, channels = (item.get(k) for k in ("width", "height", "components"))
        if any(type(v) is not int for v in (w, h, channels)) or min(w, h) < 1 or w*h > 8*1024**2:
            raise ValueError("Invalid layer dimensions")
        if meta.get("workflow") is not None:
            kind = item.get("kind")
            if (kind not in ("image_layer", "mask_layer") or not isinstance(item.get("name"), str)
                    or channels not in ((1,) if kind == "mask_layer" else (3,4))
                    or (w, h) != (meta["width"], meta["height"])):
                raise ValueError("自定义工作流图层必须与原画布的尺寸和参数类型匹配")
        elif item.get("kind") == "region":
            owner = item.get("region_id",item["layer"])
            if type(owner) is not int or owner <= 0:
                raise ValueError("Invalid region identifier")
            weight = item.get("weight", 1)
            if (channels != 1 or not isinstance(item.get("prompt"), str)
                    or type(weight) not in (float, int) or not 0 <= weight <= 1):
                raise ValueError("Expected a grayscale region mask and prompt")
            x, y = item.get("x"), item.get("y")
            if (type(x) is not int or type(y) is not int or min(x, y) < 0 or
                    x+w > meta["width"] or y+h > meta["height"]):
                raise ValueError("Region mask outside captured context")
        elif item.get("kind") == "control":
            mode = ControlMode.__members__.get(item.get("mode")) if isinstance(item.get("mode"), str) else None
            if not mode or mode.is_internal or channels not in (3, 4):
                raise ValueError("Invalid control image or mode")
            if not mode.is_ip_adapter and (w, h) != (meta["width"], meta["height"]):
                raise ValueError("Structural control must match the captured canvas")
            strength, start, end = (item.get(k) for k in ("strength", "start", "end"))
            if (any(type(v) not in (int, float) or not isfinite(v) for v in (strength, start, end))
                    or not 0 <= start <= end <= 1 or not 0 <= strength <= 4 or type(item.get("region", 0)) is not int):
                raise ValueError("Invalid control strength, range or region link")
        else:
            raise ValueError("Unknown Photoshop conditioning layer type")
        if item.get("encoding") == "png":
            length = item.get("bytes")
            if type(length) is not int or not 33 <= length <= 5*w*h + 65536:
                raise ValueError("Invalid PNG layer length")
        elif item.get("encoding", "raw") == "raw":
            length = w*h*channels
        else:
            raise ValueError("Unknown layer encoding")
        sizes.append(length)
        total += sizes[-1]
        decoded += max(meta["width"] * meta["height"], w*h*channels) if item["kind"] == "region" else w*h*4
    if max(total, decoded) > MAX_LAYER_BYTES or total > len(payload):
        raise ValueError("Conditioning images exceed payload or memory budget")
    offset = len(payload) - total
    main = payload[:offset]
    layers = []
    for item, size in zip(descriptors, sizes):
        part = payload[offset:offset+size]
        if item.get("encoding") == "png" and (bytes(part[:8]) != b"\x89PNG\r\n\x1a\n"
                or bytes(part[12:16]) != b"IHDR" or part[24] != 8 or
                struct.unpack_from(">II", part, 16) != (item["width"], item["height"])):
            raise ValueError("PNG layer dimensions or bit depth mismatch")
        layers.append((item, part))
        offset += size
    return main, layers


def region_conditioning(result, regions, extent, minimum):
    # model/region.py::process_regions receives layers from bottom to top.
    accumulated = None
    visible = []
    for region, weight in reversed(regions):
        if weight == 0 or region.bounds.area / extent.pixel_count < 2 * minimum:
            continue
        original = region.mask
        mask = Image.mask_subtract(original, accumulated) if accumulated is not None else original
        # Threshold on visible layer alpha before applying the regional prompt's weight.
        coverage = mask.average()
        if coverage < minimum:
            continue
        if weight != 1:
            image = original._qimage
            lut = bytes(round(i * weight) for i in range(256))
            pixels = image.constBits().asstring(image.sizeInBytes()).translate(lut)
            original = Image(QImage(pixels, image.width(), image.height(), image.bytesPerLine(),
                                    QImage.Format_Grayscale8).copy())
            mask = Image.mask_subtract(original, accumulated) if accumulated is not None else original
            coverage = mask.average()
        if coverage > .9 and minimum > 0:
            result.positive = region.positive
            result.control.extend(region.control)
            return
        if accumulated is None:
            accumulated = Image.copy(original)
        accumulated = Image.mask_add(accumulated, original)
        region.mask = mask
        visible.append(region)
    result.regions = list(reversed(visible))
    if accumulated is not None and accumulated.average() < .95:
        accumulated.invert()
        result.regions.insert(0, RegionInput(accumulated, Bounds.from_extent(extent), result.positive))


def layer_mask(item, data, extent):
    bounds = Bounds(item["x"], item["y"], item["width"], item["height"])
    if item.get("encoding") == "png":
        rgba = Image.from_bytes(data, "PNG")._qimage.convertToFormat(QImage.Format_RGBA8888)
        alpha = rgba.constBits().asstring(rgba.byteCount())[3::4]
    else:
        alpha = bytes(data)
    return bounds, Mask(bounds, QByteArray(alpha)).to_image(extent)


def segmentation_image(extent, layers):
    if not layers or any(item["kind"] != "region" for item, _ in layers):
        raise ValueError("Link at least one region with canvas coverage")
    image = Image.create(extent, fill=Qt.GlobalColor.white)
    for i, (item, data) in enumerate(layers):
        _, mask = layer_mask(item, data, extent)
        color = _segmentation_colors[i % len(_segmentation_colors)]
        overlay = Image.create(extent, fill=QColor(*color, 255))
        overlay._qimage.setAlphaChannel(mask._qimage)
        image.draw_image(overlay, blend=BlendMode.alpha)
    return image


def build_conditioning(meta, layers, client, arch, named=None):
    extent = Extent(meta["width"], meta["height"])
    result = ConditioningInput(meta["prompt"], meta["negative"])
    if not layers:
        return result
    weighted_regions = []
    scopes = {0: [result.control]}
    linked_layers = set()
    capabilities = control_catalog(client, arch)
    parent = meta.get("generation_region")
    for item, data in layers:
        if item["kind"] != "region":
            continue
        key = item["layer"]
        if key in linked_layers:
            raise ValueError("A layer cannot have two linked regions")
        linked_layers.add(key)
        if key == parent:
            if not item.get("unlinked"):
                result.positive = workflow.merge_prompt(item["prompt"], meta["prompt"])
                scopes.setdefault(item.get("region_id", key), []).append(result.control)
            continue
        bounds, mask = layer_mask(item, data, extent)
        region = RegionInput(mask, bounds, workflow.merge_prompt(item["prompt"], meta["prompt"]))
        weighted_regions.append((region, item.get("weight", 1)))
        scopes.setdefault(item.get("region_id",key), []).append(region.control)
    if parent and parent not in linked_layers:
        raise ValueError("找不到当前区域的图层蒙版")
    controls = ((item,data) for item,data in layers if item["kind"] == "control")
    # Krita appends the parent's controls after the common controls.
    for item, data in sorted(controls, key=lambda part: bool(part[0].get("region"))):
        mode = ControlMode[item["mode"]]
        targets = scopes.get(item.get("region", 0))
        if targets is None:
            raise ValueError("Control refers to an unbound region")
        if not capabilities[mode.name]["supported"] or any(len(target) >= client.features.max_control_layers for target in targets):
            raise ValueError(f"{mode.name} unavailable for {arch.value} or control layer limit reached")
        w, h, c = item["width"], item["height"], item["components"]
        fmt = QImage.Format_RGB888 if c == 3 else QImage.Format_RGBA8888
        image = Image.from_bytes(data, "PNG") if item.get("encoding") == "png" else Image(QImage(bytes(data), w, h, w*c, fmt).copy())
        if mode.is_lines or mode in (ControlMode.segmentation, ControlMode.stencil):
            image.make_opaque(background=Qt.GlobalColor.white)
        if mode.is_ip_adapter:
            if not arch.supports_edit:
                image = Image.scale(image, Extent(224, 224))
            elif h > extent.height:
                image = Image.scale(image, Extent(max(1, w*extent.height//h), extent.height))
        control = ControlInput(mode, image, item["strength"], (item["start"], item["end"]))
        if "named" in item:
            name = item["named"]
            if named is None or mode is not ControlMode.reference or not isinstance(name, str) or not name or name in named:
                raise ValueError("无效的参考图层名称")
            named[name] = control
        else:
            for target in targets:
                target.append(copy(control))
    region_conditioning(result, weighted_regions, extent, 0 if meta.get("upscale") else .02)
    return result
