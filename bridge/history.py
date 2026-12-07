"""Render an image embedded in a Photoshop document without enqueuing a generation."""
import struct

from PyQt5.QtCore import QBuffer, QIODevice, QRect
from PyQt5.QtGui import QColorSpace, QImage, QImageReader, QPainter

from ai_diffusion.image import Bounds, Extent, Image, Point
from ai_diffusion.settings import ImageFileFormat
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


def encode(image, format=ImageFileFormat.png):
    image._qimage.setColorSpace(QColorSpace(QColorSpace.SRgb))
    return bytes(image.to_bytes(format))


def png(image):
    return encode(image)


def place(image, placement):
    source_w, source_h, scaled_w, scaled_h, left, top, width, height = map(int, placement.split(","))
    if (image.extent != Extent(source_w, source_h) or min(width, height, scaled_w, scaled_h) < 1
            or min(left, top) < 0 or left + width > scaled_w or top + height > scaled_h
            or max(scaled_w, scaled_h, width * height) > MAX_UPSCALED_PIXELS):
        raise ValueError("历史结果对齐尺寸无效或超过回写像素上限")
    if (source_w, source_h) == (scaled_w, scaled_h):
        return Image.crop(image, Bounds(left, top, width, height))

    # Draw only the visible rectangle, using premultiplied alpha for feathered edges.
    output = QImage(width, height, QImage.Format_ARGB32_Premultiplied)
    if output.isNull():
        raise ValueError("无法为历史结果分配图像")
    output.fill(0)
    painter = QPainter(output)
    try:
        painter.setRenderHint(QPainter.SmoothPixmapTransform)
        painter.drawImage(QRect(-left, -top, scaled_w, scaled_h), image._qimage)
    finally:
        painter.end()
    return Image(output)


def export_image(image, query):
    format_name = query.get("format", "png")
    if format_name not in ImageFileFormat.__members__:
        raise ValueError("不支持的历史图像格式")
    return encode(image, ImageFileFormat[format_name])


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
    return export_image(canvas, query)


def render(output, query, body):
    length = int(query["length"])
    if not 0 < length <= len(body) or output != "history-image" and length != len(body):
        raise ValueError("文档历史图像长度无效")
    image = read_image(body[:length])
    if output in ("placed-pixels", "placed-png"):
        image = place(image, query["placement"])
        output = output.removeprefix("placed-")
    if output == "pixels":
        return result_pixels(image)
    if output == "png":
        return png(image)
    if output == "export":
        return export_image(image, query)
    offset = Point(int(query["x"]), int(query["y"]))
    if output == "graph-png":
        size = Extent(int(query["width"]), int(query["height"]))
        if min(size) < 1 or size.pixel_count > MAX_UPSCALED_PIXELS:
            raise ValueError("工作流输出画布尺寸无效")
        canvas = Image.create(size, fill=0)
        canvas.draw_image(image, offset)
        return png(canvas)
    return composite(image, query, body[length:], offset)
