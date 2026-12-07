"""Build tiny timeline metadata sections without starting Photoshop or a diffusion model."""
from io import BytesIO
import json
from pathlib import Path
from struct import pack
from tempfile import TemporaryDirectory
import unittest

from psd_tools.constants import Tag
from psd_tools.psd.descriptor import Bool, Descriptor, DescriptorBlock, Integer, List
from psd_tools.psd.header import FileHeader
from psd_tools.psd.layer_and_mask import LayerRecord, LayerRecords
from psd_tools.psd.tagged_blocks import MetadataSetting
from aiohttp.test_utils import TestClient, TestServer
from PyQt5.QtCore import QCoreApplication

from bridge.animation import keyframes
from bridge.engine import Engine
from bridge.server import application, unpack
from test_bridge import packet


def timed_layer(identifier, start, duration, keys=()):
    def stamp(frame):
        return Descriptor({b"numerator":Integer(frame*20), b"denominator":Integer(600)})
    span = Descriptor({b"Strt":stamp(start),b"inTime":stamp(0),b"outTime":stamp(duration)})
    timeline = DescriptorBlock({b"timeScope":span})
    if keys:
        track = Descriptor({b"enab":Bool(True), b"keyList":List([Descriptor({b"time":stamp(i)}) for i in keys])})
        timeline[b"trackList"] = List([track])
    metadata = MetadataSetting(key=b"tmln",data=timeline)
    layer = LayerRecord()
    layer.tagged_blocks.set_data(Tag.LAYER_ID,identifier)
    layer.tagged_blocks.set_data(Tag.METADATA_SETTING,[metadata])
    return layer


class AnimationTests(unittest.TestCase):
    def test_trimmed_exposures_in_8_16_32_bit_snapshots(self):
        records = LayerRecords([timed_layer(1,0,7),timed_layer(2,0,7),timed_layer(3,0,3),timed_layer(4,3,4),
                                timed_layer(5,2,4,keys=(0,2))])
        with TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/".runtime") as name:
            exchange = Path(name)
            snapshot = exchange/("timeline-"+"a"*32+".psd")
            query = dict(snapshot=snapshot.name,layers=[2,3,4],start=0,end=6,fps=30)
            for depth in (8,16,32):
                with self.subTest(depth=depth):
                    body = BytesIO()
                    body.write(pack(">h",len(records)))
                    records.write(body)
                    data = body.getvalue()
                    if depth == 8:
                        section = pack(">I",len(data))+data
                    else:
                        section = bytes(8)+b"8BIM"+(b"Lr16" if depth==16 else b"Lr32")+pack(">I",len(data))+data
                        section += bytes(-len(data)%4)
                    with snapshot.open("wb") as f:
                        FileHeader(depth=depth).write(f)
                        f.write(bytes(8)+pack(">I",len(section))+section)
                    self.assertEqual(keyframes(exchange,query),{"animated":True,"frames":[0,3]})
                    self.assertEqual(keyframes(exchange,query|{"start":1,"end":2}),{"animated":True,"frames":[]})
                    self.assertEqual(keyframes(exchange,query|{"layers":[1]}),{"animated":False,"frames":[]})
                    self.assertEqual(keyframes(exchange,query|{"layers":[5]}),{"animated":True,"frames":[2,4]})
            for invalid in [{"layers":[2,9]},{"snapshot":"../test.psd"},{"fps":0},{"start":7}]:
                with self.assertRaises(ValueError):
                    keyframes(exchange,query|invalid)

    def test_animation_requests_exclude_live_and_inpaint(self):
        meta = dict(width=512,height=512,strength=1,components=0,style="s",prompt="",negative="")
        for extra in [{"animation_quality":"preview"},{"animation_quality":"fast","live":True},
                      {"animation_quality":"quality","batches":2},{"animation_quality":"fast","mask":[0,0,1,1]}]:
            with self.assertRaises(ValueError):
                unpack(packet(meta|extra))


class AnimationUploadTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.qt = QCoreApplication.instance() or QCoreApplication([])

    async def test_uploaded_snapshot_is_scanned_without_a_shared_source_path(self):
        records = LayerRecords([timed_layer(5,2,4,keys=(0,2))])
        body = BytesIO()
        body.write(pack(">h", len(records)))
        records.write(body)
        section = pack(">I", len(body.getvalue())) + body.getvalue()
        snapshot = BytesIO()
        FileHeader(depth=8).write(snapshot)
        snapshot.write(bytes(8) + pack(">I", len(section)) + section)
        query = json.dumps(dict(layers=[5], start=0, end=6, fps=30)).encode()
        with TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / ".runtime") as name:
            exchange = Path(name)
            async with TestClient(TestServer(application(Engine("http://127.0.0.1:8188"), exchange)),
                                  headers={"X-Photoshop-AI": "1"}) as client:
                path = "/animation/keyframes"
                async with client.post(path, data=pack(">I", len(query)) + query + snapshot.getvalue()) as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(await response.json(), {"animated":True,"frames":[2,4]})
                async with client.post(path, data=pack(">I", len(query)) + query + b"truncated") as response:
                    self.assertEqual(response.status, 400)
                self.assertEqual(list(exchange.iterdir()), [])
