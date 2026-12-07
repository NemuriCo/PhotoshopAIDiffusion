"""Exercise the archived panel's startup, styles and controls in a real UXP dialog."""
import argparse
import asyncio
import base64
import ctypes
from ctypes import wintypes
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import mkdtemp
from time import monotonic, sleep
from urllib.request import Request, urlopen
from zipfile import ZipFile

from PyQt5.QtCore import Qt
from PyQt5.QtGui import QColor, QFont, QFontDatabase, QGuiApplication, QImage, QPainter
from check_ui_icons import icon_similarity, toolbar_icons, visible_glyph
from graph_review import graph_responses
from history_review import history_fixture, render_export
from package_ccx import package_path

ROOT = Path(__file__).resolve().parents[1]
SETTINGS_SCENES = ("connection", "style-settings", "diffusion-settings", "interface-settings", "performance-settings", "plugin-settings")
EXTRA_SCENES = (*SETTINGS_SCENES, "styles", "styles-narrow", "prompts", "queue", "modes", "inpaint-capture", "custom", "live", "upscale")
SCENES = ("generation", "regions", "regions-wide", "region-switch", "region-common", "region-repaint",
          "region-only", "region-refine", "control-values", "control-values-wide", "animation", "frame", "graph",
          "history", "history-menu", *EXTRA_SCENES)


def reference_path(scene):
    if scene == "styles-narrow":
        name = "styles-300.png"
    elif scene in SETTINGS_SCENES:
        name = scene + "-window.png"
    elif scene == "history-menu" or scene.startswith("region-"):
        name = scene+".png"
    elif scene.startswith("control-values"):
        name = "control-values.png"
    elif scene.startswith("regions"):
        name = "regions-360.png"
    else:
        name = scene+"-360.png"
    return ROOT / ".runtime/ui-review/krita-1.53.0" / name


def capture_dialog(app, directory, title, name="dialog"):
    """Capture only the unique test window. Ignore every other Photoshop/user window."""
    user32 = ctypes.windll.user32
    user32.FindWindowW.restype = wintypes.HWND
    window = user32.FindWindowW(None, title)
    if not window:
        return False
    image = app.primaryScreen().grabWindow(int(window)).toImage()
    if image.isNull() or not image.save(str(directory / f"{name}.png")):
        raise OSError("Photoshop dialog capture failed")
    (directory / ("captured" if name == "dialog" else name+".captured")).touch()
    return True


def compare_toolbar_glyphs(original, raw, data, scale, output):
    geometry_path = reference_path("generation").with_name(f"geometry-{original.width()}.json")
    original_rects = json.loads(geometry_path.read_bytes())
    x, y, w, h = original_rects["style"]
    original_rects["settingsToggle"] = [x + w + 2, y, original.width() - x - w - 4, h]
    picture = QImage(620, 395, QImage.Format_RGB32)
    picture.fill(QColor("#242424"))
    painter = QPainter(picture)
    painter.setFont(QFont("Microsoft YaHei UI", 11))
    painter.setPen(Qt.white)
    painter.drawText(20, 24, "原版与移植版图标轮廓 · 实机截图等比放大")
    painter.drawText(172, 51, "Krita AI Diffusion 1.53.0")
    painter.drawText(400, 51, "Photoshop " + data["version"])
    measured = {}
    try:
        for row, (key, label) in enumerate([("settingsToggle", "设置"), ("addControl", "添加控制层"), ("addRegion", "添加区域")]):
            original_glyph = visible_glyph(original, original_rects[key], 1)
            native_glyph = visible_glyph(raw, data["rects"][key], scale)
            expected = (original_glyph.width(), original_glyph.height())
            actual = (native_glyph.width(), native_glyph.height())
            native_logical = [round(value / scale, 2) for value in actual]
            if any(abs(a - b) > 1.5 for a, b in zip(native_logical, expected)):
                raise ValueError(f"Toolbar glyph {key} has native size {native_logical}, Krita size {expected}")
            measured[key] = {"krita": expected, "photoshop": actual, "photoshopLogical": native_logical}
            mid = 104 + 110 * row
            painter.drawText(20, mid + 5, label)
            for center, crop, factor in [(242, original_glyph, 1), (468, native_glyph, scale)]:
                magnified = crop.scaled(round(crop.width() * 4 / factor), round(crop.height() * 4 / factor),
                                        Qt.KeepAspectRatio, Qt.FastTransformation)
                painter.drawImage(center - magnified.width() // 2, mid - magnified.height() // 2, magnified)
                painter.drawText(center - 42, mid + 54, f"{crop.width()} × {crop.height()} 像素")
    finally:
        painter.end()
    if not picture.save(str(output)):
        raise OSError("Unable to save toolbar comparison")
    return measured


def publish(directory, archive, scene):
    if QFontDatabase.addApplicationFont("C:/Windows/Fonts/msyh.ttc") < 0:
        raise ValueError("Chinese font unavailable")
    data = json.loads((directory / "result.json").read_bytes())
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if not data["passed"] or digest != data["archive"]:
        raise ValueError("Host report does not match the current archive")
    switching=scene in ("region-switch","region-common","region-repaint","region-only","region-refine")
    region_scene=scene in ("regions","regions-wide","control-values","control-values-wide")
    original = QImage(str(reference_path(scene)))
    raw = QImage(str(directory / "dialog.png"))
    if original.isNull() or raw.isNull():
        raise ValueError("Missing original Qt or native Photoshop capture")
    if data.get("settingsWindow"):
        label_ids = {"interface-settings": ("languageLabel", "negativeLabel"),
                     "diffusion-settings": ("sourceLabel",)}.get(scene, ())
        if label_ids:
            scale = raw.width() / data["rects"]["settingsLayout"][2]
            data["settingsLabelPixels"] = {}
            for label in label_ids:
                x, y, w, h = data["rects"][label]
                # A native label can stretch across its row. Measure only the left text area.
                bounds = [round(value * scale) for value in (x, y, min(w, 140), h)]
                text = raw.copy(*bounds)
                light = sum(min(text.pixelColor(col, row).getRgb()[:3]) >= 180
                            for row in range(text.height()) for col in range(text.width()))
                if light < 8:
                    raise ValueError(f"设置标签 {label} 在实机截图中对比度过低，仅有 {light} 个浅色像素")
                data["settingsLabelPixels"][label] = light
        target = ROOT / "docs/ui" / data["version"]
        if target.resolve() != target:
            raise ValueError("Unexpected output directory")
        target.mkdir(exist_ok=True)
        native = raw.scaledToWidth(1050, Qt.SmoothTransformation)
        right_x = original.width()+40
        picture = QImage(right_x+native.width()+20,max(native.height(),original.height())+78,QImage.Format_RGB32)
        picture.fill(QColor("#242424"))
        painter = QPainter(picture)
        painter.setPen(Qt.white)
        painter.setFont(QFont("Microsoft YaHei UI",11))
        painter.drawText(20,27,"Krita AI Diffusion v1.53.0 · 原版 Qt 设置")
        painter.drawText(right_x,27,"Photoshop "+data["host"]+" · "+data["version"]+" 原生设置弹窗")
        painter.drawImage(20,48,original)
        painter.drawImage(right_x,48,native)
        painter.end()
        prefix = f"photoshop-{scene}"
        data["comparison"] = prefix+".png"
        if not picture.save(str(target / data["comparison"])):
            raise OSError("无法保存设置弹窗对照")
        shutil.copyfile(directory/"dialog.png",target/f"{prefix}-dialog.png")
        if scene == "style-settings":
            shutil.copyfile(directory/"style-lora-reopen.png", target/"photoshop-style-lora-reopen.png")
        (target/f"{prefix}-panel.json").write_text(json.dumps(data,ensure_ascii=False,indent=2),"utf-8")
        return
    width = data["panelWidth"]
    scale = raw.width() / (width+62)
    fields = data.get("liveFields", {}).get("inputs", [])
    if "strengthNumber" in data["rects"]:
        fields = [*fields, data["rects"]["strengthNumber"]]
    for x, y, w, h in fields:
        color = raw.pixelColor(round((x+w-4)*scale), round((y+h-4)*scale))
        if not color.isValid() or not all(32 <= channel <= 105 for channel in color.getRgb()[:3]):
            raise ValueError(f"Native numeric input background is not gray: {color.name()}")
    if scene == "generation":
        with ZipFile(archive) as package:
            data["iconScores"] = toolbar_icons(raw, data["rects"], package.read, scale)
        if min(data["iconScores"].values()) < .7:
            raise ValueError(f"Photoshop toolbar artwork mismatch: {data['iconScores']}")
    if switching:
        native=data["regionEditor"]
        original_geometry=json.loads((ROOT/".runtime/ui-review/krita-1.53.0"/(scene+".json")).read_bytes())
        data["originalRegionGeometry"]=original_geometry
        for key in ("header","editor"):
            if native[key][3]!=original_geometry[key][3]:
                raise ValueError(f"区域 {key} 的高度不符")
        if [r[3] for r in native["previews"]]!=[r[3] for r in original_geometry["previews"]]:
            raise ValueError("非活动区域摘要的高度不符")
        button=data["regionButton"]
        if button["rect"][2:]!=original_geometry["regionMask"][2:] or button["tip"]!=original_geometry["tooltip"]:
            raise ValueError(f"区域开关尺寸或提示不符：{button}, {original_geometry}")
        if scene in ("region-only","region-refine") and (button["operation"]!=original_geometry["operation"] or button["choices"]!=original_geometry["regionMenu"]):
            raise ValueError(f"区域操作或菜单不符：{button}, {original_geometry}")
        if data["rects"]["generate"][2]!=original_geometry["generate"][2]:
            raise ValueError("区域生成按钮宽度与原版不同")
        samples={}
        fixture=json.loads((ROOT/".runtime/ui-review/krita-1.53.0/region-thumbnail-fixture.json").read_bytes())
        for name,rect in native["thumbnails"].items():
            qt_rect=next(box for tip,box in original_geometry["thumbnails"].items() if tip.endswith(" "+name))
            if rect[2:]!=qt_rect[2:]:
                raise ValueError(f"{name} 缩略图尺寸不符")
            x,y,w,h=fixture[name]["area"]
            color=fixture[name]["repaint" if scene=="region-repaint" and name=="石桥" else "color"]
            samples[name]={}
            for label,fx,fy,expected in [("外部",0,0,[56]*3),("实色",.10,.50,color),
                                          ("孔洞",.375,.50,[56]*3),("半透明",.80,.50,[(v+56+1)//2 for v in color])]:
                dx,dy=(0,0) if label=="外部" else (int((x+w*fx)*rect[2]/512),int((y+h*fy)*rect[3]/512))
                colors=[im.pixelColor(int((box[0]+dx+.5)*factor),int((box[1]+dy+.5)*factor))
                        for im,box,factor in [(original,qt_rect,1),(raw,rect,scale)]]
                if any(max(abs(a-b) for a,b in zip(c.getRgb()[:3],expected))>2 for c in colors):
                    raise ValueError(f"{name} {label} 像素不符：{[c.name() for c in colors]} / {expected}")
                samples[name][label]=[c.name() for c in colors]
            error=0
            for dy in range(rect[3]):
                for dx in range(rect[2]):
                    expected=original.pixelColor(qt_rect[0]+dx,qt_rect[1]+dy).getRgb()[:3]
                    actual=raw.pixelColor(int((rect[0]+dx+.5)*scale),int((rect[1]+dy+.5)*scale)).getRgb()[:3]
                    error+=sum(abs(a-b) for a,b in zip(expected,actual))
            mae=error/(rect[2]*rect[3]*3)
            if mae>4:
                raise ValueError(f"{name} 整张缩略图的平均通道误差 {mae:.2f}")
            samples[name]["meanAbsoluteChannelError"]=round(mae,3)
        data["thumbnailSamples"]=samples
    if region_scene:
        icons = data["regionUI"]["icons"]
        expected = {"more-dark.png", "remove-dark.png"}
        if width >= 420:
            expected.update(("region-prompt-dark.png", "control-generate-dark.png"))
        if set(icons) != expected or data["regionUI"]["fromRegionsInDetails"] != (width < 420):
            raise ValueError(f"控制层操作与宽度不匹配：{icons}")
        with ZipFile(archive) as package:
            data["controlIconScores"] = {name: icon_similarity(raw, rect, package.read("assets/"+name), 16, scale)
                                         for name, rect in icons.items()}
        if min(data["controlIconScores"].values()) < .7:
            raise ValueError(f"控制层图标与原版图像不符：{data['controlIconScores']}")
    if scene == "frame":
        x, y, w, h = data["rects"]["animationTarget"]
        if (y+h)*scale > raw.height()+1:
            raise ValueError("Native screenshot clipped the target layer selector")
    x, y = data["rects"]["workspace"][:2]
    y -= 3
    crop_id = {"history":"history", "history-menu":"historyMenu", "connection":"connectionSettings",
               "styles":"styleMenu", "styles-narrow":"styleMenu", "style-settings":"styleEditor", "queue":"queueOptions", "modes":"modeMenu"}.get(scene)
    if crop_id:
        x, y, width, crop_height = data["rects"][crop_id]
    if scene=="graph":
        expected = json.loads((ROOT/".runtime/ui-review/krita-1.53.0/graph-geometry-360.json").read_bytes())
        # The split button uses a shared top and bottom edge in Photoshop.
        expected["mode"][1] = expected["generate"][1]
        expected["mode"][3] = expected["generate"][3]
        for key, rect in expected.items():
            left, top, control_width, control_height = data["rects"][key]
            if [left-x, top-y, control_width, control_height] != rect:
                raise ValueError(f"工作流控件与原版坐标不符：{key}")
    if scene == "upscale":
        _, progress_y, _, progress_h = data["rects"]["progress"]
        crop_height = progress_y + progress_h - y + 2
    elif not crop_id:
        crop_height = original.height()
    height = min(round(crop_height), int(raw.height()/scale)-round(y))
    x,y,width,height = map(round,(x,y,width,height))
    right = raw.copy(round(x*scale), round(y*scale), round(width*scale), round(height*scale))
    right = right.scaled(width, height, Qt.IgnoreAspectRatio, Qt.SmoothTransformation)
    right_x = max(original.width(), 285)+40
    picture = QImage(right_x+max(width, 315)+20, max(height,original.height())+100, QImage.Format_RGB32)
    picture.fill(QColor("#242424"))
    painter = QPainter(picture)
    painter.setPen(Qt.white)
    painter.setFont(QFont("Microsoft YaHei UI", 11))
    painter.drawText(20, 24, "Krita AI Diffusion  v1.53.0")
    painter.drawText(right_x, 24, "Photoshop " + data["host"] + "  ·  移植版 " + data["version"])
    painter.setFont(QFont("Microsoft YaHei UI", 9))
    painter.drawText(20, 46, f"原版 Qt 控件 · 简体中文 · {original.width()} 像素")
    painter.drawText(right_x, 46, f"实机脚本窗口 · {width} 逻辑像素")
    painter.drawImage(20, 58, original)
    painter.drawImage(right_x, 58, right)
    caption = ("两侧均打开原版 workflow-custom 示例，参数已重置。" if scene=="graph"
               else "两侧使用相同的 CPU 测试样图，第二张已选中。" if scene.startswith("history")
               else "两侧自定义强度为 0.76，生效区间为 0.10 至 0.80。" if scene.startswith("control-values")
               else "两个区域共用「雨后的河岸」，流水带有一个分割控制层。" if switching
               else "两侧均有一个区域和一个分割控制层。" if region_scene
               else "两侧截取连接设置中实际显示的控件。" if scene=="connection"
               else "两侧均使用同一份本机模型清单。")
    painter.drawText(20, picture.height()-16, caption+"原始 Photoshop 窗口截图另存。")
    painter.end()
    target = ROOT / "docs/ui" / data["version"]
    if target.resolve() != target or target.parent != ROOT/"docs/ui":
        raise ValueError("Unexpected output directory")
    target.mkdir(exist_ok=True)
    comparison_name=f"photoshop-{scene.removesuffix('-wide')}-{width}.png" if region_scene else f"photoshop-{scene}-{width}.png"
    data["comparison"] = comparison_name
    if not picture.save(str(target/comparison_name)):
        raise OSError("Writing native screenshot comparison failed")
    prefix = "photoshop" if scene == "generation" else f"photoshop-{scene}"
    shutil.copyfile(directory/"dialog.png", target/f"{prefix}-dialog.png")
    if scene == "live":
        progress_image = QImage(str(directory/"live-progress.png"))
        x, y, w, h = data["liveRun"]["bar"]
        left, right, center = round(x*scale), round((x+w)*scale), round((y+h/2)*scale)
        row = [progress_image.pixelColor(col, center) for col in range(left, right)]
        filled = sum(c.blue() - c.red() > 35 for c in row) / len(row)
        if abs(filled - .42) > .025:
            raise ValueError(f"Photoshop progress pixels filled {filled:.1%} instead of 42%")
        shutil.copyfile(directory/"live-progress.png", target/"photoshop-live-progress.png")
    if scene == "generation":
        data["toolbarGlyphs"] = compare_toolbar_glyphs(original, raw, data, scale, target/"toolbar-icons.png")
        shutil.copyfile(directory/"generation-refine.png", target/"photoshop-generation-refine.png")
    if "compactScroll" in data:
        view = data["compactScroll"]["start"]["viewport"]
        for name in ("compact-before", "compact-after"):
            shot = QImage(str(directory / f"{name}.png"))
            # The dialog retains the same logical width throughout the test.
            bounds = [round(view[key]*scale) for key in ("x","y","w","h")]
            x, y, w, h = bounds
            if shot.isNull() or x+w > shot.width()+1 or y+h > shot.height()+1:
                raise ValueError(f"窄面板截图不完整：{name} {bounds} / {shot.width()}×{shot.height()}")
            if not shot.copy(x,y,w,h).save(str(target / f"{name}.png")):
                raise OSError(f"无法保存窄面板截图：{name}")
    (target/f"{prefix}-panel.json").write_text(json.dumps(data,ensure_ascii=False,indent=2), "utf-8")


def main(scene):
    version = json.loads((ROOT / "plugin/manifest.json").read_bytes())["version"]
    archive = package_path(version)
    runtime = ROOT / ".runtime"
    if runtime.resolve() != runtime:
        raise ValueError("Unexpected linked test directory")
    directory = Path(mkdtemp(prefix="panel-test-", dir=runtime))
    report = directory / "result.json"
    title = "面板尺寸测试 " + directory.name
    with ZipFile(archive) as package:
        html = package.read("index.html").decode().split("<body", 1)[1].split(">", 1)[1].split("<script", 1)[0]
        icons = {n:"data:image/png;base64," + base64.b64encode(package.read(n)).decode()
                 for n in package.namelist() if n.endswith(".png")}
        html = re.sub(r'src="(assets/[^"]+)"', lambda m:'src="' + icons[m[1]] + '"', html)
        bridge_origin = json.loads(package.read("manifest.json"))["requiredPermissions"]["network"]["domains"][0]
        config = {"bridgeOrigin":bridge_origin, "html":html, "css":package.read("panel.css").decode(), "result":report.as_posix(),
                  "icons":icons, "scene":scene, "title":title, "ready":(directory/"ready.json").as_posix(),
                  "version":version, "archive":hashlib.sha256(archive.read_bytes()).hexdigest()}
        # A standalone PSJS does not inherit the installed CCX's network permissions.
        config["catalogResponses"] = {}
        config["regionScene"]=scene in ("regions","regions-wide","control-values","control-values-wide")
        config["switchScene"]=scene in ("region-switch","region-common","region-repaint","region-only","region-refine")
        config["regionScene"] |= config["switchScene"]
        if config["switchScene"]:
            config["regionEditorHeight"] = json.loads(reference_path(scene).with_suffix(".json").read_bytes())["editor"][3]
        reference = QImage(str(reference_path(scene)))
        config["panelWidth"] = (reference.width() if config["switchScene"] or scene.endswith("-wide")
                                or scene in ("live","upscale","custom") else 360)
        if scene == "styles-narrow":
            config["panelWidth"] = 301
        config["dialogHeight"] = (620 if scene.startswith("control-values") else 520 if config["regionScene"] or scene in ("history", "history-menu")
                                  else 600 if scene in EXTRA_SCENES else 400)
        if config["regionScene"]:
            config["thumbnailFixture"]=json.loads((ROOT/".runtime/ui-review/krita-1.53.0/region-thumbnail-fixture.json").read_bytes())
        if scene in ("generation", "live", "style-settings"):
            config["testFolder"]="file:/"+directory.as_posix()
        if scene == "connection":
            config["bridgeFolder"] = "file:/" + ROOT.as_posix()
        if scene.startswith("history"):
            config["historyFixture"]=history_fixture()
            config["testFolder"]="file:/"+directory.as_posix()
        for method, path in [("GET","/health"),("POST","/connect"),("GET","/jobs")]:
            request = Request("http://127.0.0.1:7823"+path, method=method, headers={"X-Photoshop-AI":"1"})
            with urlopen(request, timeout=20) as response:
                config["catalogResponses"][method+" "+bridge_origin+path] = json.load(response)
        if scene == "style-settings":
            request = Request("http://127.0.0.1:7823/styles", headers={"X-Photoshop-AI":"1"})
            with urlopen(request, timeout=20) as response:
                config["catalogResponses"]["GET "+bridge_origin+"/styles"] = json.load(response)
        if scene == "graph":
            config["testFolder"] = "file:/" + directory.as_posix()
            origin = bridge_origin
            samples = graph_responses(config["catalogResponses"]["POST "+origin+"/connect"]["comfy"])
            for route, value in samples.items():
                method, path = route.split(" ")
                config["catalogResponses"][method+" "+origin+path] = value
        if scene == "frame":
            exchange = (ROOT / ".runtime/exchange").resolve()
            if exchange.parent != ROOT / ".runtime":
                raise ValueError("Unexpected exchange directory")
            config["exchangeUrl"] = "file:/" + exchange.as_posix()
        preamble = ["const config = " + json.dumps(config) + ";", "const factories = {};"]
        for name in package.namelist():
            if name.endswith(".js"):
                preamble.append("factories[" + json.dumps(name) + "] = function(exports,require,fetch){\n" +
                                package.read(name).decode() + "\n};")
        preamble.append("const modules = " + json.dumps({name: json.loads(package.read(name))
                        for name in ("zh-cn.json", "manifest.json")}) + ";")
    script = directory / "panel.psjs"
    script.write_text("\n".join(preamble) + "\n" + (ROOT/"scripts/history_review_host.js").read_text("utf-8")+
                      "\n"+(ROOT / "tests/panel-host.js").read_text("utf-8"), "utf-8")
    app = QGuiApplication(["photoshop-panel-check"])
    subprocess.Popen([r"C:\Program Files\Adobe\Adobe Photoshop 2023\Photoshop.exe", str(script)],
                     cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW)
    print(script, flush=True)
    deadline = monotonic() + 50
    while monotonic() < deadline:
        if scene.startswith("history"):
            for request in sorted(directory.glob("history-request-*.json")):
                index = int(request.stem.rsplit("-", 1)[1])
                if not (directory/f"history-response-{index}.png").exists():
                    asyncio.run(render_export(directory,index))
        if (directory/"ready.json").is_file() and not (directory/"captured").exists():
            capture_dialog(app, directory, title)
        for name in ("compact-before", "compact-after", "live-progress", "generation-refine", "style-lora-reopen"):
            if (directory / (name+".ready")).exists() and not (directory / (name+".captured")).exists():
                capture_dialog(app, directory, title, name)
        if report.exists():
            try:
                data = json.loads(report.read_bytes())
            except (PermissionError, ValueError):
                sleep(.2)
                continue
            print(json.dumps(data, ensure_ascii=False), flush=True)
            if not data.get("passed"):
                raise RuntimeError(data.get("error", "Panel check failed"))
            if scene=="history":
                for name in data["savedImages"]:
                    img=QImage(str(directory/name))
                    if (img.width(),img.height())!=(512,512) or img.pixelColor(256,256).name()!="#cf9c88" or img.pixelColor(511,511).name()!="#ffffff":
                        raise ValueError("历史导出 PNG 的尺寸或合成像素不符")
                from history_review import full_image
                from bridge.engine import settings
                from ai_diffusion.image import Image
                decoded=Image.from_bytes(bytes(full_image(1).to_bytes(settings.history_format)))
                expected=list(decoded._qimage.pixelColor(256,256).getRgb()[:3])
                if data["reopenedPreview"]["center"]!=expected or data["reopenedHistory"]["center"]!=expected:
                    raise ValueError("重开 PSD 的画布预览或应用图层像素与内嵌图像不符")
                data["exportPixels"]={"size":[512,512],"resultCenter":"#cf9c88","canvasCorner":"#ffffff"}
                report.write_text(json.dumps(data,ensure_ascii=False),"utf-8")
            publish(directory, archive, scene)
            return
        sleep(.25)
    raise TimeoutError(report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--scene", choices=SCENES, default="generation")
    main(parser.parse_args().scene)
