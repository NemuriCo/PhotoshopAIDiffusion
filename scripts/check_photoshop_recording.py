"""Verify the packaged animation importers in desktop Photoshop with generated fixtures."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import mkdtemp
from time import monotonic, sleep
from struct import unpack_from
from zipfile import ZipFile

from PyQt5.QtCore import Qt
from PyQt5.QtGui import QImage, QColor
from PIL import Image
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from bridge.animation import scan_keyframes


def check(photoshop):
    version = json.loads((ROOT / "plugin/manifest.json").read_bytes())["version"]
    archive = ROOT / "dist/packages" / f"PhotoshopAIDiffusion-{version}.ccx"
    with ZipFile(archive) as package:
        names = ["host.js","png-host.js","recording.js"]
        if "graph-host.js" in package.namelist():
            names.extend(["animation.js","graph-host.js"])
        modules = {name: package.read(name).decode() for name in names}
    runtime = ROOT / ".runtime"
    if runtime.resolve() != runtime:
        raise ValueError("Unexpected linked test directory")
    directory = Path(mkdtemp(prefix="recording-test-", dir=runtime))
    folder = "live-" + sha256(directory.name.encode()).hexdigest()
    (directory / folder).mkdir()
    frames = []
    for index, color in enumerate(["#ff0000", "#0000ff"]):
        name = f"frame-{index:09}.png"
        image = QImage(8, 8, QImage.Format.Format_RGBA8888)
        image.fill(QColor(0, 0, 0, 0))
        for x in range(2, 6):
            for y in range(2, 6):
                image.setPixelColor(x, y, QColor(color))
        if not image.save(str(directory / folder / name)):
            raise OSError("Could not write the test frame")
        frames.append(dict(folder=folder, file=name, index=index))
    # A feathered L with a transparent hole and nonzero document coordinates.
    mask = QImage(18, 14, QImage.Format_RGBA8888)
    mask.fill(Qt.transparent)
    for y, row in enumerate([[0,64,128,64,0], [64,255,255,192,64], [128,255,0,128,0],
                             [64,255,128,0,0], [0,64,0,0,0]]):
        for x, alpha in enumerate(row):
            mask.setPixelColor(x+6, y+3, QColor(190,70,40,alpha))
    if not mask.save(str(directory/"selection-source.png")):
        raise OSError("无法写入选区测试图")
    gif_colors = [(20 + i * 7, 100, 220 - i * 5) for i in range(27)]
    result_colors = [(240 - i * 6, 80, 30 + i * 5) for i in range(27)]
    durations = [90 + i * 10 for i in range(27)]
    gif_frames = [Image.new("RGB", (8, 8), color) for color in gif_colors]
    gif_frames[0].save(directory / "animation-source.gif", save_all=True,
                       append_images=gif_frames[1:], duration=durations, loop=3)
    for i, color in enumerate(result_colors):
        Image.new("RGB", (8, 8), color).save(directory / f"expected-{i}.png")
    report = directory / "result.json"
    script = directory / "recording.psjs"
    config = json.dumps(dict(url="file:/" + directory.as_posix(), path=report.as_posix(), frames=frames,
                             archive=sha256(archive.read_bytes()).hexdigest(),
                             gif=dict(colors=gif_colors,result=result_colors,durations=durations,plays=4)))
    preamble = "const config = " + config + ";\nconst modules = {};\n"
    for name, code in modules.items():
        dependency = ("id==='uxp'?{storage:{formats:require('uxp').storage.formats,localFileSystem:"
                      "{getFolder:()=>require('uxp').storage.localFileSystem.getEntryWithUrl(config.url)}}}:require(id)"
                      if name == "png-host.js" else "require(id)")
        preamble += ("modules[" + json.dumps(name) + "] = {};\n(function(exports,require){\n" + code
                     + "\n})(modules[" + json.dumps(name)
                     + "],id=>id.startsWith('./')?modules[id.slice(2)]:" + dependency + ");\n")
    script.write_text(preamble + 'const recording = modules["recording.js"];\n'
                      + (ROOT / "tests/recording-host.js").read_text("utf-8"), encoding="utf-8")
    subprocess.Popen([str(photoshop), str(script)], cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW)
    print(script, flush=True)
    deadline = monotonic() + 90
    while monotonic() < deadline:
        if (directory / "animation-request.ready").is_file() and not (directory / "animation-plan.json").exists():
            body = (directory / "animation-request.bin").read_bytes()
            size, = unpack_from(">I", body)
            plan = scan_keyframes(BytesIO(body[4+size:]), json.loads(body[4:4+size]))
            if not plan["animated"] or not plan["frames"]:
                raise ValueError("Photoshop 快照缺少预期的图层关键帧")
            (directory / "animation-plan.json").write_text(json.dumps(plan), "utf-8")
        if report.exists():
            try:
                result = json.loads(report.read_bytes())
            except (ValueError, PermissionError):
                sleep(.2)
                continue
            print(json.dumps(result, ensure_ascii=False), flush=True)
            if not result.get("passed"):
                raise RuntimeError(result.get("error", "Photoshop host test failed"))
            return
        sleep(.25)
    raise TimeoutError(f"Photoshop did not write the host report: {report}")


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("photoshop", nargs="?", type=Path,
                      default=Path("C:/Program Files/Adobe/Adobe Photoshop 2023/Photoshop.exe"))
    check(args.parse_args().photoshop)
