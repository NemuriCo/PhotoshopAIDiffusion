"""Package an existing dist/plugin build for independent Photoshop installation."""
import hashlib
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "dist/plugin"
PACKAGES = ROOT / "dist/packages"
# This panel's release inventory. Fail visibly if the build adds or loses a file.
FILES = {
    "manifest.json", "index.html", "panel.css", "entry.js", "panel.js", "host.js", "prompt.js", "live.js", "assets/play-dark.svg", "assets/pause-dark.svg", "assets/record-dark.svg", "assets/record-active-dark.svg", "recording.js", "assets/apply-layer-dark.svg", "assets/workspace-live-dark.svg",
    "png-host.js", "conditioning.js", "zh-cn.json", "LICENSE", "NOTICE.md", "assets/generate-dark.svg",
    "assets/apply-dark.svg", "assets/discard-dark.svg", "assets/settings-dark.svg", "style-editor.js", "style-picker.js", "upscale.js", "queue.js", "generation.js",
    "assets/queue-inactive-dark.svg", "assets/queue-active-dark.svg", "assets/queue-waiting-dark.svg", "assets/random-dark.svg", "assets/control-add-dark.svg", "assets/region-add-dark.svg", "assets/workspace-generation-dark.svg", "assets/workspace-upscaling-dark.svg",
  "assets/edit-dark.svg", "assets/refine-dark.svg", "assets/inpaint-automatic-dark.svg", "assets/inpaint-fill-dark.svg", "assets/inpaint-expand-dark.svg", "assets/inpaint-add_object-dark.svg", "assets/inpaint-remove_object-dark.svg", "assets/inpaint-replace_background-dark.svg", "assets/inpaint-custom-dark.svg",
    "assets/warning-dark.svg",
    *("assets/" + p.name for p in (ROOT / "reference/krita-ai-diffusion/ai_diffusion/icons").glob("sd-version-*-dark.svg")),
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
    permissions = {"network": {"domains": ["http://127.0.0.1:7823"]}, "localFileSystem": "request"}
    if manifest["requiredPermissions"] != permissions:
        raise ValueError("Review permissions before packaging")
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
