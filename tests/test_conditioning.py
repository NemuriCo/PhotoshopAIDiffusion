import struct
import unittest
from types import SimpleNamespace
from PyQt5.QtGui import QColor
from bridge.conditioning import build_conditioning, control_catalog, layer_mask, segmentation_image, split_layers
from bridge.engine import image_from_pixels, prepare_work
from bridge.server import unpack
from ai_diffusion.image import Extent
from ai_diffusion.backend import workflow
from ai_diffusion.backend.client import ClientModels, CheckpointInfo
from ai_diffusion.backend.resources import Arch, ControlMode, ResourceKind, resource_id
from ai_diffusion.files import FileCollection, FileLibrary
from ai_diffusion.style import Styles
from test_bridge import packet


class LayerConditioningTests(unittest.TestCase):
    def setUp(self):
        self.meta = dict(width=8, height=8, components=0, prompt="scene", negative="", style="s", strength=1)
        self.client = SimpleNamespace(models=ClientModels(), features=SimpleNamespace(ip_adapter=True, max_control_layers=4))
        self.region = dict(kind="region", layer=11, x=0, y=0, width=4, height=8, components=1, prompt="blue")
        self.control = dict(kind="control", mode="reference", layer=23, region=11, width=4, height=3,
                            components=3, strength=.8, start=.1, end=.9)

    def test_segmentation_uses_layer_alpha_independently_of_prompt_weight(self):
        extent = Extent(2, 1)
        bottom = self.region | dict(width=2, height=1, weight=1)
        top = bottom | dict(layer=12, weight=.25)
        alpha = bytes([128, 255])
        image = segmentation_image(extent, [(bottom, bytes([255, 255])), (top, alpha)])
        self.assertEqual(image._qimage.pixelColor(0, 0).getRgb(), (255, 127, 127, 255))
        self.assertEqual(image._qimage.pixelColor(1, 0).getRgb(), (255, 0, 0, 255))
        _, original = layer_mask(top, alpha, extent)
        self.assertEqual(original._qimage.pixelColor(0, 0).red(), 128)

    def test_layer_packet_preserves_main_selection_and_rejects_invalid_links(self):
        layers = [self.region, self.control]
        meta = self.meta | dict(layers=layers, mask=[1,2,2,2], components=3)
        primary = bytes(8*8*3) + bytes([50,100,150,255])
        data = primary + bytes([255])*32 + bytes(36)
        header, payload = unpack(packet(meta, data))
        main, parts = split_layers(header, payload)
        self.assertEqual(main, primary)
        self.assertEqual([len(buf) for _,buf in parts], [32,36])
        for broken in [self.region | {"x": 6}, self.control | {"start": 1}, self.control | {"mode": "inpaint"}]:
            with self.assertRaises(ValueError):
                unpack(packet(meta | {"layers":[broken]}, data))
        with self.assertRaisesRegex(ValueError, "unbound region"):
            build_conditioning(self.meta, [(self.control,bytes(36))], self.client, Arch.flux2_4b)

    def test_png_alpha_offset_overlap_background_and_region_scoped_control(self):
        image = image_from_pixels(bytes([10,20,30,255])*16, 2, 8, 4)
        png = bytes(image.to_bytes())
        top = self.region | dict(layer=12, x=2, width=2, prompt="gold", encoding="png", bytes=len(png), weight=.5)
        meta = self.meta | dict(layers=[self.region, top, self.control])
        header, raw = unpack(packet(meta, bytes([255])*32 + png + bytes(36)))
        main, parts = split_layers(header, raw)
        self.assertFalse(main)
        cond = build_conditioning(header, parts, self.client, Arch.flux2_4b)
        self.assertEqual(len(cond.regions), 3)
        bg, bottom, front = cond.regions
        gray = lambda r, x: QColor(r.mask._qimage.pixel(x,0)).red()
        self.assertEqual(gray(bg,7), 255)
        self.assertEqual(gray(bottom,0), 255)
        self.assertLess(gray(bottom,2), 255)
        self.assertEqual(gray(front,0), 0)
        self.assertEqual(gray(front,2), 128)
        self.assertIn("gold", front.positive)
        self.assertFalse(cond.control)
        self.assertEqual(bottom.control[0].range, (.1,.9))
        self.assertEqual(bottom.control[0].image.extent, (4,3))
        with self.assertRaisesRegex(ValueError, "PNG layer"):
            bad = bytearray(png); struct.pack_into(">I", bad, 16, 10)
            unpack(packet(meta, bytes(32) + bad + bytes(36)))

    def test_region_coverage_graph_and_resource_gates(self):
        style = Styles.list().find("built-in/digital-artwork-xl.json")
        cp = style.checkpoints[0]
        self.client.models.checkpoints[cp] = CheckpointInfo(cp, Arch.sdxl)
        meta = self.meta | dict(width=512, height=512)
        region = self.region | dict(width=256,height=512)
        cond = build_conditioning(meta, [(region,bytes([255])*(256*512))], self.client, Arch.sdxl)
        work = prepare_work(style, self.client.models, FileLibrary(FileCollection(),FileCollection()),
                            512,512,"scene","",1,conditioning=cond)
        graph = workflow.create(work,self.client.models)
        self.assertTrue(any("Region" in n["class_type"] for n in graph.root.values()))
        full = build_conditioning(self.meta, [(self.region | {"width":8},bytes([255])*64)], self.client, Arch.sdxl)
        self.assertFalse(full.regions); self.assertIn("blue", full.positive)
        modes = control_catalog(self.client, Arch.sdxl)
        self.assertEqual(len(modes),15)
        self.assertFalse(modes["reference"]["supported"])
        self.assertTrue(modes["line_art"]["preprocessor"])
        self.assertEqual(len(modes["depth"]["presets"]),5)

    def test_multiple_layers_share_regional_control_without_duplicating_the_image(self):
        front = self.region | dict(layer=12,x=4,prompt="blue",region_id=17)
        back = self.region | dict(region_id=17)
        controls = self.control | dict(region=17)
        cond = build_conditioning(self.meta, [(back,bytes([255])*32),(front,bytes([255])*32),
                                              (controls,bytes(36))],self.client,Arch.flux2_4b)
        self.assertEqual(len(cond.regions),2)
        first, second = [r.control[0] for r in cond.regions]
        self.assertIs(first.image,second.image)
        self.assertIsNot(first,second)
        self.assertEqual(first.range,second.range)

    def test_low_weight_does_not_discard_a_covered_region_or_its_control(self):
        meta = self.meta | dict(width=100, height=100)
        region = self.region | dict(width=10, height=50, weight=.25)
        cond = build_conditioning(meta, [(region, bytes([255])*500), (self.control, bytes(36))],
                                  self.client, Arch.flux2_4b)
        foreground = cond.regions[-1]
        self.assertIn("blue", foreground.positive)
        self.assertEqual(foreground.mask.pixel(1,1), 64)
        self.assertEqual(foreground.control[0].range, (.1,.9))

    def test_control_range_matches_the_selected_model_kind(self):
        resources = self.client.models.resources
        mode, arch = ControlMode.depth, Arch.sdxl
        resources[resource_id(ResourceKind.model_patch, arch, mode)] = "depth-patch"
        patch = control_catalog(self.client, arch)[mode.name]
        self.assertTrue(patch["supported"])
        self.assertFalse(patch["has_range"])
        resources[resource_id(ResourceKind.controlnet, arch, mode)] = "depth-controlnet"
        native = control_catalog(self.client, arch)[mode.name]
        self.assertTrue(native["supported"])
        self.assertTrue(native["has_range"])
