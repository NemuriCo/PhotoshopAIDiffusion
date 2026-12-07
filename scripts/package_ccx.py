"""Package an existing dist/plugin build for independent Photoshop installation."""
import hashlib
import json
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


from build_icons import ICONS


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "dist/plugin"
PACKAGES = ROOT / "dist/packages"
# This panel's release inventory. Fail visibly if the build adds or loses a file.
FILES = {
    "manifest.json", "index.html", "panel.css", "entry.js", "panel.js", "host.js", "prompt.js", "live.js", "bridge-launcher.json",
    "recording.js", "animation.js", "graph.js", "graph-host.js", "graph-document.js", "png-host.js", "conditioning.js", "region-thumbnails.js", "panel-button.js", "zh-cn.json", "LICENSE", "NOTICE.md",
    "style-editor.js", "style-picker.js", "upscale.js", "queue.js", "generation.js", "history.js", "history-document.js", "history-geometry.js", "preferences.js", "assets/star.png",
    *(f"assets/{name}-dark.png" for name in ICONS),
}


def validate_build():
    actual = set()
    for path in BUILD.rglob("*"):
        if path.resolve() != path:
            raise ValueError(f"Unexpected link in plugin build: {path}")
        if path.is_file():
            actual.add(path.relative_to(BUILD).as_posix())
    if actual != FILES:
        raise ValueError(f"Missing: {sorted(FILES - actual)}; unexpected: {sorted(actual - FILES)}")

    manifest = json.loads((BUILD / "manifest.json").read_bytes())
    if manifest != json.loads((ROOT / "plugin/manifest.json").read_bytes()):
        raise ValueError("Built manifest is stale. Rebuild the plugin.")
    if manifest["id"] != "org.photoshopaidiffusion.panel" or manifest["manifestVersion"] != 5:
        raise ValueError("Unexpected plugin ID or manifest version")
    version = manifest["version"]
    if (not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version)
            or version != json.loads((ROOT / "package.json").read_bytes())["version"]):
        raise ValueError("Plugin version must be major.minor.patch and match package.json")
    host = manifest["host"]
    if not isinstance(host, dict) or (host["app"], host["minVersion"], host["data"]["apiVersion"]) != ("PS", "24.0.0", 2):
        raise ValueError("Expected a single Photoshop host, minimum 24.0.0, API v2")
    permissions = {"network": {"domains": ["http://localhost:7823"]}, "localFileSystem": "request",
                   "launchProcess":{"schemes":["http"], "extensions":[".cmd"]}, "clipboard":"readAndWrite"}
    if manifest["requiredPermissions"] != permissions:
        raise ValueError("Review permissions before packaging")
    launcher = json.loads((BUILD / "bridge-launcher.json").read_bytes())["path"]
    if sys.platform == "win32":
        expected = ROOT / "start-bridge.cmd"
        if not isinstance(launcher, str) or Path(launcher) != expected or expected.resolve() != expected or not expected.is_file():
            raise ValueError("Rebuild the plugin at the location of its project launcher.")
    elif launcher is not None:
        raise ValueError("Unexpected Windows launcher in a non-Windows build")
    if manifest["main"] != "index.html" or not any(
        entry["type"] == "panel" and entry["id"] == "diffusion" for entry in manifest["entrypoints"]
    ):
        raise ValueError("Missing Photoshop panel entry point")
    return version


def package():
    for directory in (BUILD, PACKAGES):
        if directory.resolve() != directory:
            raise ValueError(f"Unexpected linked directory: {directory}")
    version = validate_build()
    PACKAGES.mkdir(parents=True, exist_ok=True)
    output = PACKAGES / f"PhotoshopAIDiffusion-{version}.ccx"
    with NamedTemporaryFile(dir=PACKAGES, suffix=".tmp", delete=False) as tmp:
        temporary = Path(tmp.name)
    try:
        with ZipFile(temporary, "w") as archive:
            for name in sorted(FILES):
                # Stable entry order and timestamps make identical builds reproducible.
                entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, (BUILD / name).read_bytes(), compress_type=ZIP_DEFLATED)
        with ZipFile(temporary) as archive:
            if sorted(archive.namelist()) != sorted(FILES):
                raise ValueError("Unexpected archive layout")
            for name in FILES:
                if archive.read(name) != (BUILD / name).read_bytes():
                    raise ValueError(f"Archive verification failed: {name}")
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"{output}\n{len(FILES)} verified files; SHA-256 {hashlib.sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    package()
