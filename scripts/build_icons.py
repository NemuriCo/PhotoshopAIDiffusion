"""Render the pinned Krita artwork for Photoshop's bitmap image controls."""
from pathlib import Path
from shutil import copyfile


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "reference/krita-ai-diffusion/ai_diffusion/icons"
ICONS = {
    "generate", "apply", "discard", "settings", "warning", "queue-inactive", "queue-active",
    "queue-waiting", "random", "control-add", "region-add", "play", "pause", "record",
    "record-active", "apply-layer", "workspace-live", "workspace-generation", "workspace-upscaling", "workspace-animation",
    "workspace-custom", "save", "import", "reset", "comfyui", "context", "more", "remove", "region-prompt", "control-generate",
    "root", "link", "link-active", "link-disabled", "link-off", *(p.stem.removesuffix("-dark") for p in SOURCE.glob("control-*-dark.*")),
    "region-alpha", "region-alpha-active", "generate-region", "refine-region", "edit", "refine", "inpaint-automatic", "inpaint-fill", "inpaint-expand", "inpaint-add_object",
    "inpaint-remove_object", "inpaint-replace_background", "inpaint-custom",
    *(p.stem.removesuffix("-dark") for p in SOURCE.glob("sd-version-*-dark.svg")),
}


def build():
    from PyQt5.QtCore import QSize, Qt
    from PyQt5.QtGui import QGuiApplication, QIcon, QImage, QPainter

    app = QGuiApplication(["build-krita-icons", "-platform", "offscreen"])
    dest = ROOT / "dist/plugin/assets"
    if dest.resolve() != dest:
        raise ValueError("Unexpected linked icon directory")
    dest.mkdir(parents=True, exist_ok=True)
    star=dest/"star.png"
    if star.resolve()!=star:
        raise ValueError("Unexpected linked star icon")
    copyfile(SOURCE/"star.png",star)
    for name in sorted(ICONS):
        source = SOURCE / f"{name}-dark.svg"
        output = dest / f"{name}-dark.png"
        legacy = dest / source.name
        if output.resolve() != output or legacy.resolve() != legacy:
            raise ValueError("Unexpected linked icon")
        if not source.exists() and source.with_suffix(".png").is_file():
            copyfile(source.with_suffix(".png"),output)
            continue
        # Render with the same aspect-ratio handling that Krita uses for QToolButton.
        side = 72
        artwork = QIcon(str(source)).pixmap(QSize(side, side))
        if artwork.isNull():
            raise ValueError(f"Invalid original artwork: {source}")
        image = QImage(side, side, QImage.Format_ARGB32_Premultiplied)
        image.fill(Qt.transparent)
        painter = QPainter(image)
        painter.drawPixmap((side - artwork.width()) // 2, (side - artwork.height()) // 2, artwork)
        painter.end()
        if not any(image.pixelColor(x,y).alpha() for y in range(side) for x in range(side)):
            raise ValueError(f"Empty icon: {source}")
        if not image.save(str(output)):
            raise OSError(output)
        if legacy.is_file() and legacy.read_bytes() == source.read_bytes():
            legacy.unlink()


if __name__ == "__main__":
    build()
