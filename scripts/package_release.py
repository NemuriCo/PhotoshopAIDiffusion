"""Assemble the tested CCX, source and installation guide."""

import argparse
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
    for source, name in (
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
