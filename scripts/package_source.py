"""Archive the committed project and the pinned upstream sources needed to rebuild it."""

from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
import stat
from subprocess import check_output
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from package_ccx import PACKAGES, ROOT
from prepare_core import PIN, REF


PROJECT_PATHS = (
    ".gitignore", "LICENSE", "NOTICE.md", "README.md", "docs/STATUS.md", "docs/RELEASING.md", "docs/RELEASE-README.md", "bridge", "comfy_extension", "plugin", "scripts",
    "tests", "requirements.txt", "package.json", "package-lock.json", "update.json", "start-bridge.cmd", "package-ccx.cmd",
    "install-ccx.cmd",
)
WEBSOCKETS = "ai_diffusion/websockets"


def git(repository, *args):
    return check_output(["git", "-C", str(repository), *args])


def snapshot(repository, revision, prefix, *paths):
    data = git(repository, "archive", "--format=zip", f"--prefix={prefix}/", revision, "--", *paths)
    return ZipFile(BytesIO(data))


def merge(output, source, names):
    for entry in source.infolist():
        if entry.is_dir():
            continue
        name = entry.filename
        if name in names or stat.S_ISLNK(entry.external_attr >> 16) or ".." in PurePosixPath(name).parts:
            raise ValueError(f"Cannot distribute source entry: {name}")
        names.add(name)
        output.writestr(entry, source.read(entry), compress_type=ZIP_DEFLATED)


def package_source():
    if PACKAGES.resolve() != PACKAGES or REF.resolve() != REF or (REF / WEBSOCKETS).resolve() != REF / WEBSOCKETS:
        raise ValueError("Source inputs and output directory must be within the project")
    revision = git(ROOT, "rev-parse", "HEAD").decode("ascii").strip()
    manifest = json.loads(git(ROOT, "show", f"{revision}:plugin/manifest.json"))
    package = json.loads(git(ROOT, "show", f"{revision}:package.json"))
    version = manifest["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version) or version != package["version"]:
        raise ValueError("Version mismatch in the committed project")
    mode, kind, websocket_revision = git(REF, "ls-tree", PIN, WEBSOCKETS).split(b"\t", 1)[0].split()
    if (mode, kind) != (b"160000", b"commit"):
        raise ValueError("Expected a pinned websockets submodule")

    base = f"AI-Diffusion-{version}-source"
    output = PACKAGES / f"{base}.zip"
    upstream = f"{base}/reference/krita-ai-diffusion"
    PACKAGES.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=PACKAGES, suffix=".tmp", delete=False) as tmp:
        temporary = Path(tmp.name)
    try:
        names = set()
        with (ZipFile(temporary, "w") as archive,
              snapshot(ROOT, revision, base, *PROJECT_PATHS) as project,
              snapshot(REF, PIN, upstream, "LICENSE", "README.md", "ai_diffusion") as krita,
              snapshot(REF / WEBSOCKETS, websocket_revision.decode("ascii"), f"{upstream}/{WEBSOCKETS}",
                       "LICENSE", "src") as websocket):
            for source in (project, krita, websocket):
                merge(archive, source, names)
            # A source ZIP carries a pinned snapshot without a Git checkout.
            marker = f"{upstream}/SOURCE_REVISION"
            archive.writestr(ZipInfo(marker), f"{PIN}\n")
        with ZipFile(temporary) as archive:
            if set(archive.namelist()) != names | {marker} or archive.testzip() is not None:
                raise ValueError("Source archive verification failed")
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"{output}\nRevision {revision}; {len(names) + 1} verified files")


if __name__ == "__main__":
    package_source()
