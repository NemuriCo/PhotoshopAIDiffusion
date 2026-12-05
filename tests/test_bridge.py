import json
import struct
import unittest
from bridge.engine import image_from_pixels, prepare_work, prepare_upscale, result_pixels
from bridge.server import unpack
from ai_diffusion.backend import workflow
from ai_diffusion.backend.api import InpaintMode
from ai_diffusion.backend.client import ClientModels, CheckpointInfo
from ai_diffusion.backend.resources import Arch
from ai_diffusion.files import FileCollection, FileLibrary
from ai_diffusion.style import Styles
from ai_diffusion.image import Bounds, Mask
from PyQt5.QtCore import QByteArray


def packet(meta, pixels=b""):
    header = json.dumps(meta).encode()
    return struct.pack(">I", len(header)) + header + pixels


class ContractTests(unittest.TestCase):
    def test_full_strength_edit_and_custom_fill(self):
        style = Styles.list().find("built-in/digital-artwork-xl.json")
        models = ClientModels()
        cp = style.checkpoints[0]
        models.checkpoints[cp] = CheckpointInfo(cp, Arch.sdxl)
        files = FileLibrary(FileCollection(), FileCollection())
        raw = bytes(512 * 512 * 3)
        image = image_from_pixels(raw, 512, 512, 3)
        meta = dict(width=512, height=512, components=3, style=style.filename,
                    prompt="landscape", negative="", strength=1, editing=True)
        unpack(packet(meta, raw))
        with self.assertRaises(ValueError):
            unpack(packet(meta, b""))
        work = prepare_work(style, models, files, 512, 512, "landscape", "", 1, image, editing=True)
        self.assertEqual(work.kind.name, "refine")
        self.assertTrue(work.conditioning.edit_reference)
        custom = dict(fill="border", seamless=False, focus=True)
        mask = Mask(Bounds(128, 128, 256, 256), QByteArray(bytes([255]) * 256**2))
        work = prepare_work(style, models, files, 512, 512, "landscape", "", 1, image, mask,
                            InpaintMode.custom, custom=custom, selection_size=[128, 128])
        self.assertEqual(work.inpaint.fill.name, "border")
        self.assertTrue(work.inpaint.use_condition_mask)
        self.assertFalse(work.inpaint.use_inpaint_model)
        self.assertGreater(work.inpaint.feather, 0)
        self.assertTrue(workflow.create(work, models).node_count)

    def test_simple_and_tiled_upscale(self):
        opts = dict(model="upscale.pth", factor=1.5, refine=False, overlap=48, guidance=0.0, use_prompt=True)
        style = Styles.list().find("built-in/digital-artwork-xl.json")
        models = ClientModels()
        models.upscalers = [opts["model"]]
        models.checkpoints[style.checkpoints[0]] = CheckpointInfo(style.checkpoints[0], Arch.sdxl)
        data = bytes(513 * 512 * 3)
        meta = dict(width=513, height=512, components=3, prompt="hills", negative="", style=style.filename,
                    strength=1, upscale=opts)
        unpack(packet(meta, data))
        for change in ({"factor": 4.1}, {"overlap": 999}, {"refine": 1}, {"guidance": -1}):
            with self.assertRaises(ValueError):
                unpack(packet(meta | {"upscale": opts | change}, data))
        image = image_from_pixels(data, 513, 512, 3)
        for refine in (False, True):
            work = prepare_upscale(opts | {"refine": refine}, image, models, FileLibrary(FileCollection(), FileCollection()),
                                   style if refine else None, "hills", "", .3)
            self.assertEqual(work.extent.target, (770, 768))
            self.assertEqual(work.kind.name, "upscale_tiled" if refine else "upscale_simple")
            graph = workflow.create(work, models)
            types = {n["class_type"] for n in graph.root.values()}
            self.assertIn("ImageUpscaleWithModel", types)
            if refine:
                self.assertEqual(work.upscale.tile_overlap, 48)
                self.assertIn("hills", json.dumps(graph.root))

    def test_frame_parser(self):
        meta = dict(width=2, height=1, components=3, prompt="猫", negative="", style="s", strength=.5)
        _, data = unpack(packet(meta, bytes(6)))
        self.assertEqual(len(data), 6)
        for changes in ({"width": True}, {"height": -1}, {"strength": float("nan")},
                        {"components": 2}, {"width": 2**30}, {"strength": 1}, {"seed": -1},
                        {"seed": 2**32}, {"batches": 11}, {"resolution": .2}, {"replace": "all"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                unpack(packet(meta | changes, bytes(6)))

    def test_rgba_and_odd_rgb_stride(self):
        for c, raw, expected in ((4, b"\x01\x02\x03\x80", b"\x01\x02\x03\x80"),
                                 (3, b"\xf0\x33\x05", b"\xf0\x33\x05\xff")):
            self.assertEqual(result_pixels(image_from_pixels(raw, 1, 1, c)), expected)

    def test_png_fallback_header_matches_canvas(self):
        image = image_from_pixels(bytes([1, 2, 3, 128]) * 6, 3, 2, 4)
        encoded = bytes(image.to_bytes())
        meta = dict(width=3, height=2, components=0, encoding="png", prompt="x", negative="", style="s", strength=.6)
        _, pixels = unpack(packet(meta, encoded))
        self.assertEqual(bytes(pixels), encoded)
        with self.assertRaises(ValueError):
            unpack(packet(meta | {"width": 6}, encoded))

    def test_selection_payload_and_upstream_mask(self):
        meta = dict(width=512, height=512, components=3, mask=[1, 3, 5, 7],
                    prompt="x", negative="", style="s", strength=.6)
        data = bytes(512**2*3) + bytes(range(35))
        unpack(packet(meta, data))
        for changes in ({"mask": [508, 0, 5, 7]}, {"mask": [1, 3, 4, 7]}):
            with self.assertRaises(ValueError):
                unpack(packet(meta | changes, data))
        style = Styles.list().find("built-in/digital-artwork-xl.json")
        models = ClientModels()
        cp = style.checkpoints[0]
        models.checkpoints[cp] = CheckpointInfo(cp, Arch.sdxl)
        mask = Mask(Bounds(*meta["mask"]), QByteArray(data[-35:]))
        work = prepare_work(style, models, FileLibrary(FileCollection(), FileCollection()),
                            512, 512, "x", "", .6, image_from_pixels(data[:-35], 512, 512, 3), mask)
        self.assertEqual(work.inpaint.target_bounds, mask.bounds)
        self.assertEqual(work.kind.name, "refine_region")
        graph = workflow.create(work, models)
        self.assertIn("SetLatentNoiseMask", {n["class_type"] for n in graph.root.values()})

    def test_real_upstream_graphs_with_fixture_inventory(self):
        style = Styles.list().find("built-in/digital-artwork-xl.json")
        models = ClientModels()
        cp = style.checkpoints[0]
        models.checkpoints[cp] = CheckpointInfo(cp, Arch.sdxl)
        files = FileLibrary(FileCollection(), FileCollection())
        for strength in (1, .6):
            image = image_from_pixels(bytes(1024*1024*3), 1024, 1024, 3) if strength < 1 else None
            work = prepare_work(style, models, files, 1024, 1024, "mountains", "", strength, image)
            graph = workflow.create(work, models)
            types = {n["class_type"] for n in graph.root.values()}
            self.assertIn("ETN_SaveImageCache", types)
            self.assertIn("CheckpointLoaderSimple", types)
            self.assertEqual("ETN_LoadImageCache" in types, strength < 1)
            self.assertEqual(work.models.checkpoint, cp)
            self.assertIn("mountains", json.dumps(graph.root))
