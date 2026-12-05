"""Pixel fixtures and independent checks for the Photoshop region round trip."""
import json

from PyQt5.QtCore import Qt
from PyQt5.QtGui import QImage, QColor, QPainter

# Canvas rectangles in bottom-to-top order, keyed by their expected panel prompts.
REGIONS = [
    ("石桥", (60, 80, 245, 175), 1.0),
    ("流水", (180, 120, 210, 130), .25),
]


def make_region_layers(directory):
    for index, (_, (x, y, w, h), _) in enumerate(REGIONS):
        image = QImage(512, 512, QImage.Format_ARGB32)
        image.fill(Qt.transparent)
        paint = QPainter(image)
        paint.fillRect(x, y, w, h, QColor(40, 90, 170) if index == 0 else QColor(60, 160, 90))
        if index == 1:
            paint.setCompositionMode(QPainter.CompositionMode_Source)
            paint.fillRect(x, y, w // 2, h, QColor(60, 160, 90, 128))
        paint.end()
        if not image.save(str(directory / f"region-{index}.png")):
            raise IOError("无法保存区域图层样本")


async def check_control_workflow(body, comfy):
    """Compile the real Photoshop request without starting a ComfyUI prompt."""
    import asyncio
    import sys
    from contextlib import suppress
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from PyQt5.QtCore import QCoreApplication
    from bridge.conditioning import build_conditioning, split_layers
    from bridge.engine import Engine, prepare_work, resolve_arch
    from bridge.server import unpack
    from ai_diffusion.backend import workflow
    from ai_diffusion.style import Styles

    app = QCoreApplication.instance() or QCoreApplication([])
    async def events():
        while True:
            app.processEvents()
            await asyncio.sleep(.015)

    pump = asyncio.create_task(events())
    engine = Engine(comfy)
    try:
        await asyncio.wait_for(engine.connect(), 20)
        client = engine.client
        meta, payload = unpack(body)
        base, layers = split_layers(meta, payload)
        if base or meta.get("mask") or (meta["width"],meta["height"],meta["components"]) != (512,512,0):
            raise ValueError("预期整图文生图请求及单独的控制层")
        controls = [item for item, _ in layers if item["kind"]=="control"]
        linked = [item for item, _ in layers if item.get("prompt")=="流水"]
        owner = linked[0]["region_id"]
        if len(linked)!=2 or len({item["layer"] for item in linked})!=2 or any(item["region_id"]!=owner for item in linked):
            raise ValueError("同一区域的两个图层没有分别传入蒙版")
        if len(controls)!=1 or controls[0]["region"]!=owner or controls[0]["mode"]!="segmentation":
            raise ValueError("生成请求的控制层或区域有误")
        style = Styles.list().find(meta["style"])
        cond = build_conditioning(meta, layers, client, resolve_arch(style,client.models))
        scoped = [r for r in cond.regions if "流水" in r.positive]
        if len(scoped)!=2 or any(len(r.control)!=1 or r.control[0].range!=(.1,.8) for r in scoped):
            raise ValueError("两个区域蒙版未同时收到控制图和时间范围")
        work = prepare_work(style,client.models,engine.files,512,512,meta["prompt"],meta["negative"],
                            meta["strength"],conditioning=cond,seed=42)
        graph = workflow.create(work,client.models)
        applied = [n["inputs"] for n in graph.root.values() if n["class_type"]=="ControlNetApplyAdvanced"]
        params = [(n["strength"],n["start_percent"],n["end_percent"]) for n in applied]
        if not params or any(values!=(.76,.1,.8) for values in params):
            raise ValueError(f"实际控制节点的强度或范围未正确传递：{params}")
        missing = {n["class_type"] for n in graph.root.values() if n["class_type"] not in client.models.node_inputs}
        if missing:
            raise ValueError(f"本机缺少节点：{sorted(missing)}")
        return {"checkpoint":work.models.checkpoint, "nodeCount":graph.node_count, "regionLayer":owner,
                "linkedLayers":[item["layer"] for item in linked], "controlledMasks":len(scoped),
                "controlNode":"ControlNetApplyAdvanced", "strength":params[0][0],
                "startPercent":params[0][1], "endPercent":params[0][2]}
    finally:
        await engine.close()
        pump.cancel()
        with suppress(asyncio.CancelledError):
            await pump


def check_region_packet(body):
    n = int.from_bytes(body[:4], "big")
    meta = json.loads(body[4:4+n])
    offset = 4 + n
    layers = meta["layers"]
    if (meta["width"], meta["height"], meta["components"], len(layers)) != (512, 512, 0, 2):
        raise ValueError("分割请求未使用真实的两张整幅画布区域蒙版")
    for index, (layer, (name, (x, y, w, h), weight)) in enumerate(zip(layers, REGIONS)):
        fields = ("kind", "prompt", "x", "y", "width", "height", "weight", "components", "bytes")
        if tuple(layer[k] for k in fields) != ("region", name, x, y, w, h, weight, 1, w*h):
            raise ValueError(f"区域 {index} 的范围、权重或顺序不符：{layer}")
        row = bytes([255])*w if index == 0 else bytes([128])*(w//2) + bytes([255])*(w-w//2)
        if body[offset:offset+w*h] != row*h:
            raise ValueError(f"区域 {index} 的图层透明度与提交蒙版不符")
        offset += w*h
    if offset != len(body):
        raise ValueError("蒙版数据多出未声明的像素")
    return layers


def check_segmentation(directory):
    before, original, result, composite = [
        QImage(str(directory / name)).convertToFormat(QImage.Format_ARGB32)
        for name in ("before.png", "original.png", "layer.png", "photoshop.png")
    ]
    if any((im.width(), im.height()) != (512, 512) for im in (before, original, result, composite)):
        raise ValueError("未取得完整的源图、结果层和 Photoshop 合成")
    if original != before or result != composite:
        raise ValueError("源图被更改或新图层与画布输出不一致")
    x0, y0, w, h = REGIONS[1][1]
    for y in range(512):
        for x in range(512):
            alpha = (128 if x-x0 < w//2 else 255) if x0 <= x < x0+w and y0 <= y < y0+h else 0
            if result.pixelColor(x, y).getRgb() != (255, 255-alpha, 255-alpha, 255):
                raise ValueError(f"分割图像素不符：({x},{y})")
    return {"size":[512,512], "pixels":512**2, "originalUnchanged":True, "maxChannelError":0}

def compare_upstream(directory):
    """Run the original layer-mask and segmentation methods on the same PNG layer inputs."""
    import sys
    from pathlib import Path
    from types import MethodType, SimpleNamespace
    from PyQt5.QtCore import QRect
    from PyQt5.QtGui import QFont, QGuiApplication

    root = Path(__file__).resolve().parents[1]
    directory = directory.resolve()
    if not directory.is_relative_to(root / ".runtime"):
        raise ValueError("比较仅使用工程内的验收目录")
    reference = root / "reference/krita-ai-diffusion"
    preview = root / ".runtime/ui-review/krita-1.53.0"
    for filename in ("ai_diffusion/model/control.py", "ai_diffusion/layer.py"):
        if (preview / filename).read_bytes() != (reference / filename).read_bytes():
            raise ValueError("预览宿主与固定版本的原码不符")
    sys.path[:0] = [str(preview), str(reference / "tests/mock")]
    from ai_diffusion.model.model import DocumentModel  # Initializes upstream's model/control cycle.
    from ai_diffusion.model.control import ControlLayer
    from ai_diffusion.layer import Layer
    from ai_diffusion.image import Bounds, Image

    app = QGuiApplication.instance() or QGuiApplication(["region-review", "-platform", "offscreen"])
    layers = []
    for i, (_, rect, _) in enumerate(REGIONS):
        png = QImage(str(directory / f"region-{i}.png"))
        layer = SimpleNamespace(type=SimpleNamespace(is_mask=False),
                                get_pixels=lambda bounds, time, img=png: Image(img.copy(*bounds)),
                                compute_bounds=lambda rect=rect: Bounds(*rect))
        layer.get_mask = MethodType(Layer.get_mask, layer)
        layers.append(layer)
    regions = SimpleNamespace(layers=SimpleNamespace(all=layers), find_linked=lambda layer, link: layer)
    control = SimpleNamespace(_model=SimpleNamespace(active_regions=regions))
    control._segmentation_region_image = MethodType(ControlLayer._segmentation_region_image, control)
    upstream = ControlLayer._segmentation_image_from_regions(control, Bounds(0, 0, 512, 512))._qimage
    actual = QImage(str(directory / "layer.png"))
    if upstream.convertToFormat(QImage.Format_ARGB32) != actual.convertToFormat(QImage.Format_ARGB32):
        raise ValueError("Photoshop 分割图与 Krita 原版输出有像素差异")
    sheet = QImage(840, 341, QImage.Format_RGB32)
    sheet.fill(QColor("#242629"))
    painter = QPainter(sheet)
    painter.setRenderHint(QPainter.SmoothPixmapTransform)
    painter.setPen(Qt.white)
    painter.setFont(QFont("Microsoft YaHei", 15))
    painter.drawText(12, 30, "区域分割图 · 同一组图层蒙版")
    painter.setFont(QFont("Microsoft YaHei", 11))
    for i, (title, image) in enumerate([
            ("Photoshop 输入画布", QImage(str(directory / "before.png"))),
            ("Krita v1.53.0 原版函数", upstream), ("Photoshop 24.7 结果图层", actual)]):
        x = 12 + i * 278
        painter.drawText(x, 59, title)
        painter.drawImage(QRect(x, 68, 260, 260), image)
    painter.end()
    if not sheet.save(str(directory / "comparison.png")):
        raise IOError("无法写入实测对照图")
    return {"upstreamPixels":512**2, "maxChannelError":0}


if __name__ == "__main__":
    import argparse
    from pathlib import Path
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    print(compare_upstream(parser.parse_args().directory))
