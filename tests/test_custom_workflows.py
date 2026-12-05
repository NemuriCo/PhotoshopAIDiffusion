import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from bridge.custom_workflows import WorkflowLibrary, describe, import_graph, prepare_graph, streaming_prompt
from bridge.engine import image_from_pixels
from ai_diffusion.backend import workflow
from ai_diffusion.backend.client import CheckpointInfo, ClientModels
from ai_diffusion.backend.comfy_workflow import ComfyObjectInfo
from ai_diffusion.backend.resources import Arch
from ai_diffusion.image import Bounds, Mask
from ai_diffusion.style import Styles
from PyQt5.QtCore import QByteArray


def node(kind, **inputs):
    return {"class_type":kind, "inputs":inputs}


class GraphTests(unittest.TestCase):
    def test_cached_websocket_outputs_preserve_literal_and_linked_names(self):
        definitions = ComfyObjectInfo({
            "StringReplace": {"input": {"required": {}}},
            "ETN_KritaOutput": {"input": {"required": {"name": ["STRING"]}}},
        })
        prompt = {"1": node("ImageInvert", image=["0", 0]),
                  "2": node("ETN_KritaOutput", images=["1", 0], name=["a", 0]),
                  "3": node("ETN_KritaOutput", images=["1", 0], name="图层"),
                  "ps-output-2": node("Other")}
        first = streaming_prompt(prompt, "first", definitions)
        second = streaming_prompt(prompt, "second", definitions)
        self.assertIs(first["1"], prompt["1"])
        self.assertIs(first["ps-output-2"], prompt["ps-output-2"])
        for key in ("2", "3"):
            link = first[key]["inputs"]["name"]
            self.assertEqual(link, second[key]["inputs"]["name"])
            self.assertEqual(first[key]["inputs"]["images"], ["1", 0])
            for graph, job_id in ((first, "first"), (second, "second")):
                identity = graph[link[0]]
                self.assertEqual(identity, node("StringReplace", string=prompt[key]["inputs"]["name"],
                                                find=job_id, replace=job_id))
        self.assertEqual(prompt["2"]["inputs"]["name"], ["a", 0])
        self.assertIs(streaming_prompt(prompt, "legacy", ComfyObjectInfo({})), prompt)

    def test_pinned_upstream_examples(self):
        data = Path(__file__).resolve().parents[1] / "reference/krita-ai-diffusion/tests/data"
        definitions = ComfyObjectInfo(json.loads((data/"object_info.json").read_bytes()))
        mask_graphs = []
        for name in ("workflow-ui", "workflow-api", "workflow-custom"):
            graph = import_graph(json.loads((data/(name+".json")).read_bytes()), definitions)
            params = describe(graph)["parameters"]
            if name == "workflow-custom":
                self.assertEqual([p["label"] for p in params],["Prompt","Steps","CFG"])
                self.assertEqual([p["group"] for p in params],["","Detail","Detail"])
            else:
                self.assertEqual([(p["name"],p["kind"]) for p in params],[("Zauber","mask_layer")])
                mask_graphs.append(sorted(n.type for n in graph))
        self.assertEqual(mask_graphs[0],mask_graphs[1])

    def test_style_and_synced_prompt_use_original_sampler_and_prompt_evaluation(self):
        models = ClientModels()
        style = Styles.list().find("built-in/digital-artwork-xl.json")
        cp = style.checkpoints[0]
        models.checkpoints[cp] = CheckpointInfo(cp, Arch.sdxl)
        graph = import_graph({"1":node("ETN_KritaStyle",name="风格",sampler_preset="regular"),
                              "2":node("ETN_KritaStyleAndPrompt",sampler_preset="auto")},models.node_inputs)
        meta = dict(strength=1,style=style.filename,prompt="blue sky",negative="red")
        image = image_from_pixels(bytes(3*64),8,8,3)
        work = prepare_graph(graph,{"revision":describe(graph)["revision"],"params":{"风格":style.filename}},
                             meta,image,None,{},models,42)
        custom = work.custom_workflow
        self.assertEqual(custom.params["风格"].models.checkpoint,cp)
        self.assertEqual(custom.sampling, workflow.sampling_from_style(style,1,False))
        self.assertIn("blue sky",custom.positive_evaluated)
        self.assertIn("red",custom.negative_evaluated)

    def test_older_output_widget_and_current_boolean_schema(self):
        defs = ComfyObjectInfo({"ETN_KritaOutput":{"input":{"required":{"images":["IMAGE"]},
            "optional":{"x":["INT",{"default":0}], "resize_canvas":["BOOLEAN",{"default":False}]}}},
            "Flag":{"input":{"required":{"enabled":["BOOLEAN",{"default":True}]}}}})
        legacy = {"version":0.4,"links":[[1,8,0,9,0,"IMAGE"]],"nodes":[
            {"id":8,"type":"Flag","widgets_values":[False],"inputs":[]},
            {"id":9,"type":"ETN_KritaOutput","widgets_values":["PNG"],"inputs":[{"name":"images","link":1}]}]}
        converted = import_graph(legacy, defs)
        self.assertIs(next(converted.find(type="Flag")).inputs["enabled"],False)
        out = next(converted.find(type="ETN_KritaOutput"))
        self.assertEqual((out.inputs["x"],out.inputs["resize_canvas"]),(0,False))
        self.assertNotIn("format",out.inputs)
        single = legacy | {"links":[], "nodes":legacy["nodes"][:1]}
        self.assertIs(next(iter(import_graph(single,defs))).inputs["enabled"],False)

    def test_native_and_ui_formats_discover_connected_choices(self):
        defs = ComfyObjectInfo({
            "ETN_Parameter":{"input":{"required":{"name":["STRING"], "type":["STRING"], "default":["STRING"]}}},
            "Consumer":{"input":{"required":{"option":["COMBO",{"options":["甲","乙"]}]}}},
        })
        name = "2. 参数组/1. 选项"
        native = {"8":node("Consumer", option=["3",0]), "3":node("ETN_Parameter", name=name, type="choice", default="乙")}
        ui = {"version":0.4, "nodes":[
            {"id":8, "type":"Consumer", "inputs":[{"name":"option","link":4}], "widgets_values":["甲"]},
            {"id":3, "type":"ETN_Parameter", "inputs":[], "widgets_values":[name,"choice","乙"]}],
            "links":[[4,3,0,8,0,"*"]]}
        expected = describe(import_graph(native,defs))
        self.assertEqual(describe(import_graph(ui,defs)),expected)
        p, = expected["parameters"]
        self.assertEqual((p["kind"],p["label"],p["group"],p["choices"],p["default"]),
                         ("choice","选项","参数组",["甲","乙"],"乙"))
        duplicate = native | {"4":native["3"]}
        self.assertEqual(describe(import_graph(duplicate,defs))["duplicates"],[name])
        for broken in ({"0":node("X", arg=["0",0])}, {"0":node("X", arg=["1",0])}, {"0":{}}):
            with self.assertRaises(ValueError):
                import_graph(broken,defs)

    def test_library_reopen_copy_overwrite_delete_and_remote_collision(self):
        with TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/".runtime") as root:
            folder = Path(root)/"workflows"
            remote = {"示例":{"0":node("Remote")}}
            library = WorkflowLibrary(folder, remote)
            graph = {"0":node("Local")}
            self.assertEqual(library.save("示例", graph),"示例 (1)")
            reopened = WorkflowLibrary(folder,remote)
            self.assertEqual(reopened.read("示例","remote"), remote["示例"])
            self.assertEqual(reopened.read("示例 (1)"), graph)
            self.assertEqual(reopened.save("示例", graph),"示例 (2)")
            self.assertEqual(reopened.save("示例 (1)",remote["示例"],True),"示例 (1)")
            self.assertEqual(reopened.read("示例 (1)"),remote["示例"])
            for unsafe in ["../cover", "CON", "a:b", "x/y", "a\\b"]:
                with self.assertRaises(ValueError):
                    reopened.save(unsafe,graph)
            reopened.remove("示例 (2)")
            self.assertEqual([r["id"] for r in reopened.list()],["示例","示例 (1)"])

    def test_expand_selection_seed_layer_and_scalar_inputs(self):
        models = ClientModels()
        graph = import_graph({
            "1":node("ETN_KritaCanvas"), "2":node("ETN_KritaSelection",context="mask bounds",padding=1),
            "3":node("ETN_Parameter", name="启用", type="toggle", default=True),
            "4":node("ETN_KritaImageLayer",name="底色"), "5":node("ETN_KritaMaskLayer",name="蒙版"),
            "6":node("Consumer", canvas=["1",0], w=["1",1], seed=["1",3], mask=["2",0], active=["2",1],
                     x=["2",2], y=["2",3], enabled=["3",0], image=["4",0], alpha=["5",0])},models.node_inputs)
        image = image_from_pixels(bytes([3,9,27])*64,8,8,3)
        mask = Mask(Bounds(2,3,2,1),QByteArray(bytes([64,192])))
        spec = {"revision":describe(graph)["revision"], "params":{"启用":False}}
        meta = {"strength":1}
        layers = {("底色","image_layer"):[image], ("蒙版","mask_layer"):[mask.to_image(image.extent)]}
        work = prepare_graph(graph,spec,meta,image,mask,layers.copy(),models,42)
        self.assertEqual(work.inpaint.target_bounds,Bounds(1,2,4,3))
        self.assertEqual(work.image.extent,(4,3))
        q = work.images.hires_mask._qimage
        self.assertEqual([q.pixelColor(x,1).red() for x in range(4)],[0,64,192,0])
        compiled = workflow.create(work,models)
        consumer = next(compiled.find(type="Consumer"))
        self.assertEqual([consumer.inputs[k] for k in ("w","seed","x","y","enabled","active")],[4,42,1,2,False,True])
        for bad in [spec | {"revision":"old"}, spec | {"params":{"启用":"false"}}]:
            with self.assertRaises(ValueError):
                prepare_graph(graph,bad,meta,image,mask,layers.copy(),models,42)
