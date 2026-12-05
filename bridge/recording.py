"""Persist lossless live frames in the project's exchange directory."""
from hashlib import sha256
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

from PyQt5.QtGui import QColorSpace
from ai_diffusion.image import Extent, Image, Point


def save_frame(exchange: Path, source: str, image: Image, extent: Extent, offset: Point):
    # The Photoshop path identifies the recording. Never use it as a write destination.
    key = sha256(source.replace("\\", "/").casefold().encode("utf-8")).hexdigest()
    folder = exchange / ("live-" + key)
    if folder.resolve() != folder:
        raise ValueError("录制目录指向项目交换目录之外")
    folder.mkdir(exist_ok=True)
    indices = (int(m[1]) for p in folder.iterdir() if (m := re.fullmatch(r"frame-(\d{9})\.png", p.name)))
    index = max(indices, default=-1) + 1
    canvas = Image.copy(image) if extent == image.extent else Image.create(extent, fill=0)
    if extent != image.extent:
        canvas.draw_image(image, offset)
    canvas._qimage.setColorSpace(QColorSpace(QColorSpace.SRgb))
    with NamedTemporaryFile(dir=folder, delete=False) as stream:
        temp = Path(stream.name)
    try:
        temp.write_bytes(bytes(canvas.to_bytes()))
        while index < 10**9:
            name = f"frame-{index:09}.png"
            try:
                # Windows rename fails if the destination exists, including on FAT/exFAT.
                if os.name == "nt":
                    temp.rename(folder / name)
                else:
                    os.link(temp, folder / name)
            except FileExistsError:
                index += 1
            else:
                return {"folder": folder.name, "file": name, "index": index}
        raise ValueError("录制帧序号超出范围")
    finally:
        temp.unlink(missing_ok=True)
