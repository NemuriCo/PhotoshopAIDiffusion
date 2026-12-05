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
from check_ui_icons import icon_similarity, toolbar_icons
from graph_review import graph_responses
from history_review import history_fixture, render_export

ROOT = Path(__file__).resolve().parents[1]


def capture_dialog(app, directory, title):
    """Capture only the unique test window. Ignore every other Photoshop/user window."""
    user32 = ctypes.windll.user32
    user32.FindWindowW.restype = wintypes.HWND
    window = user32.FindWindowW(None, title)
    if not window:
        return False
    image = app.primaryScreen().grabWindow(int(window)).toImage()
    if image.isNull() or not image.save(str(directory / "dialog.png")):
        raise OSError("Photoshop dialog capture failed")
    (directory / "captured").touch()
    return True


def publish(directory, archive, scene):
    if QFontDatabase.addApplicationFont("C:/Windows/Fonts/msyh.ttc") < 0:
        raise ValueError("Chinese font unavailable")
    data = json.loads((directory / "result.json").read_bytes())
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if not data["passed"] or digest != data["archive"]:
        raise ValueError("Host report does not match the current archive")
    switching=scene in ("region-switch","region-common","region-repaint","region-only","region-refine")
    region_scene=scene in ("regions","regions-wide","control-values","control-values-wide")
    filename=scene+".png" if switching else "control-values.png" if scene.startswith("control-values") else "regions-360.png" if region_scene else "history-menu.png" if scene=="history-menu" else f"{scene}-360.png"
    original = QImage(str(ROOT / ".runtime/ui-review/krita-1.53.0" / filename))
    raw = QImage(str(directory / "dialog.png"))
    if original.isNull() or raw.isNull():
        raise ValueError("Missing original Qt or native Photoshop capture")
    width = original.width() if switching or scene.endswith("-wide") else 360
    scale = raw.width() / (width+62)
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
    if scene=="history":
        x,y=data["rects"]["history"][:2]
    if scene=="history-menu":
        x,y,width,_=data["rects"]["historyMenu"]
    if scene=="graph":
        expected = json.loads((ROOT/".runtime/ui-review/krita-1.53.0/graph-geometry-360.json").read_bytes())
        for key, rect in expected.items():
            left, top, width, height = data["rects"][key]
            if [left-x, top-y, width, height] != rect:
                raise ValueError(f"工作流控件与原版坐标不符：{key}")
    height = min(original.height(), int(raw.height()/scale)-y)
    right = raw.copy(round(x*scale), round(y*scale), round(width*scale), round(height*scale))
    right = right.scaled(width, height, Qt.IgnoreAspectRatio, Qt.SmoothTransformation)
    right_x=original.width()+40
    picture = QImage(right_x+width+20, height+100, QImage.Format_RGB32)
    picture.fill(QColor("#242424"))
    painter = QPainter(picture)
    painter.setPen(Qt.white)
    painter.setFont(QFont("Microsoft YaHei UI", 11))
    painter.drawText(20, 24, "Krita AI Diffusion  v1.53.0")
    painter.drawText(right_x, 24, "Photoshop " + data["host"] + "  ·  移植版 " + data["version"])
    painter.setFont(QFont("Microsoft YaHei UI", 9))
    painter.drawText(20, 46, f"原版 Qt 控件 · 简体中文 · {original.width()} 像素")
    painter.drawText(right_x, 46, f"实机脚本窗口 · {width} 逻辑像素")
    painter.drawImage(20, 58, original.copy(0,0,original.width(),height))
    painter.drawImage(right_x, 58, right)
    caption = ("两侧均打开原版 workflow-custom 示例，参数已重置。" if scene=="graph"
               else "两侧使用相同的 CPU 测试样图，第二张已选中。" if scene.startswith("history")
               else "两侧自定义强度为 0.76，生效区间为 0.10 至 0.80。" if scene.startswith("control-values")
               else "两个区域共用「雨后的河岸」，流水带有一个分割控制层。" if switching
               else "两侧均有一个区域和一个分割控制层。" if region_scene
               else "两侧均选中 Digital Artwork，强度 100%。")
    painter.drawText(20, height+84, caption+"原始 Photoshop 窗口截图另存。")
    painter.end()
    target = ROOT / "docs/ui" / data["version"]
    if target.resolve() != target or target.parent != ROOT/"docs/ui":
        raise ValueError("Unexpected output directory")
    target.mkdir(exist_ok=True)
    comparison_name=f"photoshop-{scene.removesuffix('-wide')}-{width}.png" if region_scene else f"photoshop-{scene}-{width}.png"
    if not picture.save(str(target/comparison_name)):
        raise OSError("Writing native screenshot comparison failed")
    prefix = "photoshop" if scene == "generation" else f"photoshop-{scene}"
    shutil.copyfile(directory/"dialog.png", target/f"{prefix}-dialog.png")
    (target/f"{prefix}-panel.json").write_text(json.dumps(data,ensure_ascii=False,indent=2), "utf-8")


def main(scene):
    version = json.loads((ROOT / "plugin/manifest.json").read_bytes())["version"]
    archive = ROOT / "dist/packages" / f"PhotoshopAIDiffusion-{version}.ccx"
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
        config = {"html":html, "css":package.read("panel.css").decode(), "result":report.as_posix(),
                  "icons":icons, "scene":scene, "title":title, "ready":(directory/"ready.json").as_posix(),
                  "version":version, "archive":hashlib.sha256(archive.read_bytes()).hexdigest()}
        # A standalone PSJS does not inherit the installed CCX's network permissions.
        config["catalogResponses"] = {}
        config["regionScene"]=scene in ("regions","regions-wide","control-values","control-values-wide")
        config["switchScene"]=scene in ("region-switch","region-common","region-repaint","region-only","region-refine")
        config["regionScene"] |= config["switchScene"]
        reference_name = scene+".png" if config["switchScene"] else "control-values.png" if scene.startswith("control-values") else "regions-360.png"
        config["panelWidth"]=QImage(str(ROOT/".runtime/ui-review/krita-1.53.0"/reference_name)).width() if config["switchScene"] or scene.endswith("-wide") else 360
        if config["regionScene"]:
            config["thumbnailFixture"]=json.loads((ROOT/".runtime/ui-review/krita-1.53.0/region-thumbnail-fixture.json").read_bytes())
        if scene=="generation":
            config["testFolder"]="file:/"+directory.as_posix()
        if scene.startswith("history"):
            config["historyFixture"]=history_fixture()
            config["testFolder"]="file:/"+directory.as_posix()
        for method, path in [("GET","/health"),("POST","/connect"),("GET","/jobs")]:
            request = Request("http://127.0.0.1:7823"+path, method=method, headers={"X-Photoshop-AI":"1"})
            with urlopen(request, timeout=20) as response:
                config["catalogResponses"][method+" "+request.full_url] = json.load(response)
        if scene == "graph":
            config["testFolder"] = "file:/" + directory.as_posix()
            origin = "http://127.0.0.1:7823"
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
        preamble.append("const modules = {'zh-cn.json':" + package.read("zh-cn.json").decode() + "};")
    script = directory / "panel.psjs"
    script.write_text("\n".join(preamble) + "\n" + (ROOT/"scripts/history_review_host.js").read_text("utf-8")+
                      "\n"+(ROOT / "tests/panel-host.js").read_text("utf-8"), "utf-8")
    app = QGuiApplication(["photoshop-panel-check"])
    subprocess.Popen([r"C:\Program Files\Adobe\Adobe Photoshop 2023\Photoshop.exe", str(script)],
                     cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW)
    print(script, flush=True)
    deadline = monotonic() + 50
    while monotonic() < deadline:
        if scene=="history":
            for index in (1,2,3):
                if (directory/f"history-request-{index}.json").exists() and not (directory/f"history-response-{index}.png").exists():
                    asyncio.run(render_export(directory,index))
        if (directory/"ready.json").is_file() and not (directory/"captured").exists():
            capture_dialog(app, directory, title)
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
                if data["reopenedHistory"]["center"]!=expected:raise ValueError("重开 PSD 并应用后图层像素与内嵌图像不符")
                data["exportPixels"]={"size":[512,512],"resultCenter":"#cf9c88","canvasCorner":"#ffffff"}
                report.write_text(json.dumps(data,ensure_ascii=False),"utf-8")
            publish(directory, archive, scene)
            return
        sleep(.25)
    raise TimeoutError(report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--scene", choices=["generation","regions","regions-wide","region-switch","region-common","region-repaint","region-only","region-refine","control-values","control-values-wide","animation","frame","graph","history","history-menu"], default="generation")
    main(parser.parse_args().scene)
