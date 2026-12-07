"""Read exposure boundaries and property keys from the Photoshop timeline snapshot."""
from fractions import Fraction
import math
import re

from psd_tools.constants import Tag
from psd_tools.psd.bin_utils import bounded_reader, read_fmt
from psd_tools.psd.header import FileHeader
from psd_tools.psd.layer_and_mask import LayerRecords
from psd_tools.psd.tagged_blocks import TaggedBlock


def layer_records(stream):
    # Read layer headers and descriptors. Skip the document preview, layer pixels and resources.
    header = FileHeader.read(stream)
    version = header.version
    size = "I" if version == 1 else "Q"
    for _ in range(2):
        stream.seek(read_fmt("I",stream)[0], 1)

    def records(body):
        return LayerRecords.read(body, read_fmt("h",body)[0], version=version)

    with bounded_reader(stream, read_fmt(size,stream)[0]) as section:
        length, = read_fmt(size,section)
        primary = []
        if length:
            with bounded_reader(section,length) as body:
                primary = records(body)
        if header.depth in (16,32):
            marker = section.read(4)
            if marker in (b"8BIM", b"8B64"):
                section.seek(-4,1)
            elif len(marker) == 4:
                section.seek(int.from_bytes(marker,"big"),1)
            while section.read(4) in (b"8BIM", b"8B64"):
                key = section.read(4)
                length, = read_fmt(TaggedBlock._length_format(key,version),section)
                with bounded_reader(section,length) as body:
                    if key in (Tag.LAYER_16, Tag.LAYER_32):
                        return records(body)
                section.seek(-length % 4,1)
        return primary


def keyframes(exchange, query):
    name = query.get("snapshot") if isinstance(query, dict) else None
    if not isinstance(name, str) or not re.fullmatch(r"timeline-[0-9a-f]{32}\.ps[db]", name):
        raise ValueError("时间轴快照文件名无效")
    path = exchange / name
    if path.resolve() != path or not path.is_file():
        raise ValueError("找不到项目交换目录中的时间轴快照")
    with path.open("rb") as stream:
        return scan_keyframes(stream, query)


def scan_keyframes(stream, query):
    if not isinstance(query, dict):
        raise ValueError("时间轴请求无效")
    layers = query.get("layers")
    first, last, fps = (query.get(k) for k in ("start","end","fps"))
    if (not isinstance(layers,list) or not layers or any(type(i) is not int or i <= 0 for i in layers)
            or type(first) is not int or type(last) is not int or not 0 <= first <= last
            or type(fps) not in (float,int) or not math.isfinite(fps) or fps <= 0):
        raise ValueError("时间轴图层或播放范围无效")
    rate = Fraction(str(fps))

    def time(value):
        return Fraction(value[b"numerator"].value, value[b"denominator"].value)

    wanted, found, keys, exposures = set(layers), set(), set(), set()
    active_scope = None
    for layer in layer_records(stream):
        identifier = layer.tagged_blocks.get_data(Tag.LAYER_ID)
        if identifier not in wanted:
            continue
        found.add(identifier)
        for meta in layer.tagged_blocks.get_data(Tag.METADATA_SETTING, []):
            if meta.key != b"tmln":
                continue
            scope = meta.data[b"timeScope"]
            offset = time(scope[b"Strt"])
            begin = round((offset + time(scope[b"inTime"])) * rate)
            end = round((offset + time(scope[b"outTime"])) * rate)
            if identifier == layers[0]:
                active_scope = (begin,end)
            elif begin < end:
                exposures.add((begin,end))
            for track in meta.data.get(b"trackList", []):
                if not track.get(b"enab",True):
                    continue
                for group in (track,track.get(b"effectParams",{})):
                    for key in group.get(b"keyList",[]):
                        frame = round((offset + time(key[b"time"])) * rate)
                        if begin <= frame < end:
                            keys.add(frame)
    if found != wanted:
        raise ValueError("读取快照时图层已改变")
    if len(exposures) > 1:
        keys.update(frame for span in exposures for frame in span)
    if active_scope:
        keys = {frame for frame in keys if active_scope[0] <= frame < active_scope[1]}
    return {"animated":bool(keys), "frames":sorted(frame for frame in keys if first <= frame <= last)}
