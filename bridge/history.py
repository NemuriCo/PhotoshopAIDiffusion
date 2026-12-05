"""Render an image embedded in a Photoshop document without enqueuing a generation."""
import struct

from PyQt5.QtCore import QBuffer, QIODevice
from PyQt5.QtGui import QColorSpace, QImageReader

from ai_diffusion.image import Extent, Image, Point
from .engine import MAX_PIXELS, MAX_UPSCALED_PIXELS, image_from_pixels, result_pixels


def read_image(raw):
    buffer = QBuffer()
    buffer.setData(raw)
    buffer.open(QIODevice.ReadOnly)
    reader = QImageReader(buffer)
    size = reader.size()
    if (bytes(reader.format()).lower() not in (b"webp", b"png", b"jpeg") or
            min(size.width(), size.height()) < 1 or size.width() * size.height() > MAX_UPSCALED_PIXELS):
        raise ValueError("文档历史图像格式或尺寸无效")
    image = reader.read()
    if image.isNull():
        raise ValueError("无法解码文档历史图像：" + reader.errorString())
    return Image(image)


def png(image):
    image._qimage.setColorSpace(QColorSpace(QColorSpace.SRgb))
    return bytes(image.to_bytes())


def composite(image, query, raw, offset):
    width, height, components = (int(query[k]) for k in ("w", "h", "c"))
    if min(width, height) < 1 or width * height > MAX_PIXELS:
        raise ValueError("历史图像画布尺寸无效")
    if components == 0:
        if len(raw) < 33 or raw[:8] != b"\x89PNG\r\n\x1a\n" or struct.unpack_from(">II", raw, 16) != (width, height):
            raise ValueError("无效的 PNG 画布")
        canvas = Image.from_bytes(raw, "PNG")
    elif components in (3, 4):
        canvas = image_from_pixels(raw, width, height, components)
    else:
        raise ValueError("历史图像通道数无效")
    canvas.draw_image(image, Point(*offset))
    return png(canvas)


def render(output, query, body):
    length = int(query["length"])
    if not 0 < length <= len(body) or output != "history-image" and length != len(body):
        raise ValueError("文档历史图像长度无效")
    image = read_image(body[:length])
    if output == "pixels":
        return result_pixels(image)
    if output == "png":
        return png(image)
    offset = Point(int(query["x"]), int(query["y"]))
    if output == "graph-png":
        size = Extent(int(query["width"]), int(query["height"]))
        if min(size) < 1 or size.pixel_count > MAX_UPSCALED_PIXELS:
            raise ValueError("工作流输出画布尺寸无效")
        canvas = Image.create(size, fill=0)
        canvas.draw_image(image, offset)
        return png(canvas)
    return composite(image, query, body[length:], offset)
