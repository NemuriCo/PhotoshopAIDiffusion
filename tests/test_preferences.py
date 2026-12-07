import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import unquote

import bridge
from ai_diffusion.backend.client import ClientEvent, TranslationPackage
from ai_diffusion.image import Extent, Image
from ai_diffusion.settings import Settings
from bridge.engine import Engine, Job
from bridge.history import export_image, place, read_image, render
from bridge.preferences import default_preferences, read_preferences, save_preferences
from bridge.translation import PromptTranslator


class PreferencesTest(unittest.TestCase):
    def test_atomic_project_update_applies_preset_and_preserves_other_values(self):
        source = Settings()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "settings.json"
            path.write_text('{"server_url":"127.0.0.1:8190","other":"keep"}', encoding="utf-8")
            updated = save_preferences(
                {"performance_preset": "low", "selection_feather": 18, "language": "zh-cn"}, source, path)
            self.assertEqual(updated["selection_feather"], 18)
            self.assertEqual(updated["language"], "zh-cn")
            self.assertEqual(updated["max_pixel_count"], 2)
            self.assertTrue(updated["tiled_vae"])
            self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["other"], "keep")
            self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["server_url"], "127.0.0.1:8190")
            before = path.read_bytes()
            with self.assertRaises(ValueError):
                save_preferences({"selection_feather": 40, "language": "en"}, source, path)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(read_preferences(source), updated)
            self.assertEqual(set(default_preferences()), set(updated))

    def test_batch_completion_assigns_every_output(self):
        engine = Engine("http://127.0.0.1:8188")
        first, second = Job(8,8), Job(8,8)
        engine.jobs = {"job": first, "job:1": second}
        ids = list(engine.jobs)
        engine.batches["job"] = ids
        engine.update_batch(SimpleNamespace(event=ClientEvent.progress, progress=.25), ids)
        self.assertEqual([first.state, second.progress], ["running", .25])
        images = [SimpleNamespace(extent=Extent(8,8), size=10), SimpleNamespace(extent=Extent(8,8), size=20)]
        engine.update_batch(SimpleNamespace(event=ClientEvent.finished, job_id="job", images=images, error=""), ids)
        self.assertIs(first.image, images[0])
        self.assertIs(second.image, images[1])
        self.assertEqual(engine.history_bytes, 30)
        self.assertNotIn("job", engine.batches)

    def test_history_formats_have_the_expected_signature_and_keep_result_dimensions(self):
        extent = Extent(53, 31)
        image = Image.create(extent, fill=0xff876543)
        for format, signature in [("png_small", b"\x89PNG"), ("webp", b"RIFF"),
                                  ("webp_lossless", b"RIFF"), ("jpeg", b"\xff\xd8\xff")]:
            with self.subTest(format=format):
                output = export_image(image, {"format":format})
                self.assertTrue(output.startswith(signature))
                self.assertEqual(read_image(output).extent, extent)

    def test_placed_history_preserves_alpha_and_only_renders_the_visible_rectangle(self):
        image = Image.create(Extent(2, 2), fill=0x80708090)
        archive = export_image(image, {"format": "png"})
        query = {"length": str(len(archive)), "placement": "2,2,8,6,2,1,5,4"}
        pixels = render("placed-pixels", query, archive)
        self.assertEqual(len(pixels), 5 * 4 * 4)
        self.assertEqual(set(pixels[3::4]), {128})
        self.assertEqual(read_image(render("placed-png", query, archive)).extent, Extent(5, 4))
        self.assertEqual(place(image, "2,2,2,2,1,0,1,2").extent, Extent(1, 2))
        with self.assertRaises(ValueError):
            place(image, "2,2,8,6,7,1,5,4")


class TranslationTest(unittest.IsolatedAsyncioTestCase):
    async def test_full_width_comma_keeps_the_color_clause_in_the_translation(self):
        calls = []
        responses = {"天空换成夜晚的星空": "The sky for the night sky.", "偏紫黑色": "Purple black."}

        async def translate(url, timeout):
            fragment = unquote(url.rsplit("/", 1)[1])
            calls.append(fragment)
            return responses[fragment]

        client = SimpleNamespace(
            features=SimpleNamespace(languages=[TranslationPackage("zh","Chinese")]),
            models=SimpleNamespace(node_inputs={"ETN_Translate"}), _get=translate)
        translator = PromptTranslator()
        text = "天空换成夜晚的星空，偏紫黑色"
        result = await translator.translate(client, text, "zh", prepare=True)
        self.assertEqual(result, "The sky for the night sky, Purple black")
        self.assertEqual(calls, ["天空换成夜晚的星空", "偏紫黑色"])
        self.assertEqual(await translator.translate(client,text + "。","zh"),
                         "The sky for the night sky, Purple black.")
        self.assertEqual(await translator.translate(client,text,""), text)

    async def test_translation_requires_explicit_setup_and_preserves_prompt_syntax(self):
        class Client:
            features = SimpleNamespace(languages=[TranslationPackage("zh","Chinese")])
            models = SimpleNamespace(node_inputs={"ETN_Translate"})

            def __init__(self):
                self.calls = []

            async def _get(self, url, timeout):
                self.calls.append(url)
                return "white bird"

        client = Client()
        translator = PromptTranslator()
        prompt = "(白鸟:1.2), <lora:anime_v1:0.7>, embedding:EasyNegative, best quality"
        with self.assertRaises(ValueError):
            await translator.translate(client,prompt,"zh")
        self.assertEqual(client.calls,[])
        first = await translator.translate(client,prompt,"zh",prepare=True)
        self.assertEqual(first,"(white bird:1.2), <lora:anime_v1:0.7>, embedding:EasyNegative, best quality")
        self.assertEqual(await translator.translate(client,prompt,"zh"),first)
        self.assertEqual(len(client.calls),1)
        self.assertEqual(await translator.translate(client,"lang:en 保留原文","zh")," 保留原文")
        self.assertEqual(translator.status(client)["languagePack"], "verified")
