"""Run the packaged recording importer in desktop Photoshop on two CPU-generated frames."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import mkdtemp
from time import monotonic, sleep
from zipfile import ZipFile

from PyQt5.QtCore import Qt
from PyQt5.QtGui import QImage, QColor


ROOT = Path(__file__).resolve().parents[1]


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
    report = directory / "result.json"
    script = directory / "recording.psjs"
    config = json.dumps(dict(url="file:/" + directory.as_posix(), path=report.as_posix(), frames=frames,
                             archive=sha256(archive.read_bytes()).hexdigest()))
    preamble = "const config = " + config + ";\nconst modules = {};\n"
    for name, code in modules.items():
        preamble += ("modules[" + json.dumps(name) + "] = {};\n(function(exports,require){\n" + code
                     + "\n})(modules[" + json.dumps(name)
                     + "],id=>id.startsWith('./')?modules[id.slice(2)]:require(id));\n")
    script.write_text(preamble + 'const recording = modules["recording.js"];\n'
                      + (ROOT / "tests/recording-host.js").read_text("utf-8"), encoding="utf-8")
    subprocess.Popen([str(photoshop), str(script)], cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW)
    print(script, flush=True)
    deadline = monotonic() + 45
    while monotonic() < deadline:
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
