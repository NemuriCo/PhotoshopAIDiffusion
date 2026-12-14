"""Assemble the tested CCX, source and installation guide."""

import argparse
import hashlib
import json
from pathlib import Path
from shutil import copy2
from tempfile import NamedTemporaryFile, TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from package_ccx import PACKAGES, ROOT, package_path, validate_build
from prepare_core import REF, prepare


EXTENSION = "photoshop-ai-diffusion-bridge"


def collect_files(base, destination, suffixes):
    result = {}
    for path in sorted(base.rglob("*")):
        if path.is_symlink() or path.resolve() != path:
            raise ValueError(f"Unexpected link in release input: {path}")
        if path.is_file() and path.suffix in suffixes and "__pycache__" not in path.parts:
            name = path.relative_to(base).as_posix()
            result[f"{destination}/{name}"] = path
    return result


def build_extension(version, release):
    with TemporaryDirectory(dir=release, prefix="extension-") as temporary:
        path = Path(temporary)
        runtime = path / ".runtime"
        prepare(runtime)
        files = {
            "__init__.py": ROOT / "comfy_extension/__init__.py",
            "requirements.txt": ROOT / "requirements.txt",
            "plugin/manifest.json": ROOT / "plugin/manifest.json",
            "LICENSE": ROOT / "LICENSE",
            "NOTICE.md": ROOT / "NOTICE.md",
            "README.md": ROOT / "docs/RELEASE-README.md",
        }
        files.update(collect_files(ROOT / "bridge", "bridge", {".py"}))
        files.update(collect_files(runtime / "core", ".runtime/core", {
            "", ".csv", ".json", ".md", ".py", ".pyi", ".txt", ".typed",
        }))
        files.update(collect_files(REF / "ai_diffusion/tags", "reference/krita-ai-diffusion/ai_diffusion/tags", {".csv", ".md"}))
        output = release / f"AI-Diffusion-{version}-ComfyUI-Bridge.zip"
        # Create the ZIP next to its destination so it inherits the release directory's ACL.
        with NamedTemporaryFile(dir=release, suffix=".tmp", delete=False) as archive_file:
            archive_path = Path(archive_file.name)
        try:
            with ZipFile(archive_path, "w", compression=ZIP_DEFLATED) as archive:
                for name, source in sorted(files.items()):
                    archive.write(source, f"{EXTENSION}/{name}")
            with ZipFile(archive_path) as archive:
                if set(archive.namelist()) != {f"{EXTENSION}/{name}" for name in files} or archive.testzip():
                    raise ValueError("Extension archive verification failed")
            archive_path.replace(output)
        finally:
            archive_path.unlink(missing_ok=True)


def build_windows(version):
    ccx = package_path(version)
    output = PACKAGES / f"AI-Diffusion-{version}-Windows.zip"
    if output.resolve() != output or ccx.resolve() != ccx:
        raise ValueError("Unexpected link in Windows package paths")
    contents = ccx.read_bytes()
    script = (ROOT / "scripts/Install.cmd.in").read_text(encoding="utf-8")
    script = script.replace("@VERSION@", version).replace("@HASH@", hashlib.sha256(contents).hexdigest())
    with ZipFile(ccx) as archive:
        if json.loads(archive.read("manifest.json")) != json.loads((ROOT / "plugin/manifest.json").read_bytes()):
            raise ValueError("Rebuild the CCX before packaging")
        for name in ("manifest.json", "panel.js", "updates.js"):
            script = script.replace(f"@{name}@", hashlib.sha256(archive.read(name)).hexdigest())
    guide = (
        "请完整解压，登录 Creative Cloud，保存工作并退出 Photoshop。优先双击同目录的 CCX，按提示安装。\r\n仅在双击 CCX 无响应时运行 Install.cmd，按 Y 确认备用安装。"
        "无需安装 Python。脚本只安装 Photoshop 插件。ComfyUI 端的安装方法见 README.md。\r\n"
        f"对应源码和 GPL v3 许可见 https://github.com/NemuriCo/PhotoshopAIDiffusion/releases/tag/v{version}\r\n"
    )
    # Keep localized text out of cmd.exe's batch parser on legacy Windows code pages.
    messages = (ROOT / "scripts/Install-messages.txt.in").read_text(encoding="utf-8")
    files = {
        "Install.cmd": script.replace("\n", "\r\n").encode("ascii"),
        "Install-messages.txt": messages.replace("@VERSION@", version).replace("\n", "\r\n").encode("utf-8"),
        ccx.name: contents,
        "安装说明.txt": guide.encode(),
        "README.md": (ROOT / "docs/RELEASE-README.md").read_bytes(),
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
        "NOTICE.md": (ROOT / "NOTICE.md").read_bytes(),
    }
    prefix = output.stem + "/"
    with NamedTemporaryFile(dir=PACKAGES, suffix=".tmp", delete=False) as temp:
        path = Path(temp.name)
    try:
        with ZipFile(path, "w", ZIP_DEFLATED) as archive:
            for name, data in files.items():
                archive.writestr(prefix + name, data)
        with ZipFile(path) as archive:
            if archive.namelist() != [prefix + name for name in files] or any(
                archive.read(prefix + name) != data for name, data in files.items()
            ):
                raise ValueError("Windows package verification failed")
        path.replace(output)
    finally:
        path.unlink(missing_ok=True)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--include-bridge", action="store_true", help="Also build the standalone custom_nodes ZIP")
    args = parser.parse_args()
    version = validate_build()
    feed = json.loads((ROOT / "update.json").read_bytes())
    if (feed.get("version") != version or feed.get("download") != package_path(version).name
            or not isinstance(feed.get("changelog"), str) or not feed["changelog"].strip()):
        raise ValueError("Update update.json to match this CCX and include release notes")
    release = ROOT / "dist/releases" / f"v{version}"
    if release.resolve() != release:
        raise ValueError("Release output must remain within the project")
    release.mkdir(parents=True, exist_ok=True)
    if args.include_bridge:
        build_extension(version, release)
    windows = build_windows(version)
    for source, name in (
        (windows, windows.name),
        (package_path(version), f"AI-Diffusion-{version}.ccx"),
        (PACKAGES / f"AI-Diffusion-{version}-source.zip", f"AI-Diffusion-{version}-source.zip"),
        (ROOT / "docs/RELEASE-README.md", "README.md"),
    ):
        if (release / name).resolve() != release / name:
            raise ValueError(f"Linked release output: {name}")
        copy2(source, release / name)
    print(release)


if __name__ == "__main__":
    main()
