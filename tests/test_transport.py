"""Loopback protocol fixture. This test does not run a model or Photoshop."""
import asyncio
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

try:
    from asyncio import timeout
except ImportError:  # Python 3.10, where aiohttp already depends on async-timeout.
    from async_timeout import timeout

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PyQt5.QtCore import QCoreApplication
from bridge.engine import Engine, Job, MAX_PIXELS, image_from_pixels, result_pixels
from ai_diffusion.image import Bounds, Extent, Image
from bridge.server import ACTIVITY, application, serve, wait_for_idle
from test_bridge import packet


class TransportTest(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.qt = QCoreApplication.instance() or QCoreApplication([])

    async def test_idle_counts_plugin_requests_and_waits_for_jobs(self):
        engine = Engine("http://127.0.0.1:8188")
        with TemporaryDirectory(dir=Path.cwd() / ".runtime") as tmp, patch("bridge.server.monotonic", return_value=0) as clock:
            app = application(engine, Path(tmp))
            activity = app[ACTIVITY]
            started, release = asyncio.Event(), asyncio.Event()

            async def slow_request(_request):
                started.set()
                await release.wait()
                return web.Response()

            app.router.add_get("/slow", slow_request)
            async with TestClient(TestServer(app)) as client:
                clock.return_value = 10
                async with client.get("/health") as response:
                    self.assertEqual(response.status, 403)
                self.assertEqual(activity.last_used, 0)
                headers = {"X-Photoshop-AI": "1"}
                async with client.get("/health", headers=headers) as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.headers["Cache-Control"], "no-store")
                self.assertEqual(activity.last_used, 10)
                inflight = asyncio.create_task(client.get("/slow", headers=headers))
                await asyncio.wait_for(started.wait(), 2)
                idle = asyncio.create_task(wait_for_idle(activity, engine, .1))

                async def wait_for_activity(at):
                    clock.return_value = at
                    async with timeout(2):
                        while activity.last_used != at and not idle.done():
                            await asyncio.sleep(.01)
                    self.assertFalse(idle.done())

                try:
                    await wait_for_activity(20)
                    job = engine.jobs["generation"] = Job(512, 512)
                    release.set()
                    async with await inflight as response:
                        self.assertEqual(response.status, 200)
                    await wait_for_activity(30)
                    job.state = "running"
                    await wait_for_activity(40)
                    job.state = "done"
                    clock.return_value = 40.05
                    await asyncio.sleep(.05)
                    self.assertFalse(idle.done())
                    clock.return_value = 40.11
                    await asyncio.wait_for(idle, 2)
                finally:
                    release.set()
                    await asyncio.gather(inflight, return_exceptions=True)
                    idle.cancel()
                    await asyncio.gather(idle, return_exceptions=True)

    async def test_idle_exit_closes_the_http_runner_and_engine(self):
        engine = Engine("http://127.0.0.1:8188")
        with patch.object(engine, "close", wraps=engine.close) as close:
            await asyncio.wait_for(serve(engine, port=0, idle_timeout=.05), 2)
        close.assert_awaited_once()

    async def test_stop_requires_plugin_header_and_idle_bridge(self):
        engine = Engine("http://127.0.0.1:8188")
        with TemporaryDirectory(dir=Path.cwd() / ".runtime") as tmp:
            app = application(engine, Path(tmp))
            activity = app[ACTIVITY]
            started, release = asyncio.Event(), asyncio.Event()

            async def slow_request(_request):
                started.set()
                await release.wait()
                return web.Response()

            app.router.add_get("/slow", slow_request)
            headers = {"X-Photoshop-AI": "1"}
            async with TestClient(TestServer(app)) as client:
                self.assertEqual((await client.post("/shutdown")).status, 403)
                job = engine.jobs["generation"] = Job(32, 32)
                for state in ("queued", "running"):
                    job.state = state
                    self.assertEqual((await client.post("/shutdown", headers=headers)).status, 409)
                    self.assertFalse(activity.stopping)
                job.state = "done"
                inflight = asyncio.create_task(client.get("/slow", headers=headers))
                try:
                    await asyncio.wait_for(started.wait(), 2)
                    self.assertEqual((await client.post("/shutdown", headers=headers)).status, 409)
                    self.assertFalse(activity.stopping)
                finally:
                    release.set()
                    await inflight
                health = await (await client.get("/health", headers=headers)).json()
                self.assertTrue(health["managed_shutdown"])
                self.assertFalse(health["stopping"])
                response = await client.post("/shutdown", headers=headers)
                self.assertEqual(response.status, 200)
                self.assertEqual(await response.json(), {"stopping": True})
                self.assertTrue((await (await client.get("/health", headers=headers)).json())["stopping"])
                self.assertEqual((await client.get("/jobs", headers=headers)).status, 503)
                await asyncio.wait_for(wait_for_idle(activity, engine, 600), 1)

    async def test_shutdown_waits_for_the_http_acknowledgement_to_be_written(self):
        engine = Engine("http://127.0.0.1:8188")
        ack_started, release_ack = asyncio.Event(), asyncio.Event()
        original = web.Response.write_eof

        async def delay_ack(response, *args, **kwargs):
            if response.body == b'{"stopping": true}':
                ack_started.set()
                await release_ack.wait()
            await original(response, *args, **kwargs)

        with TemporaryDirectory(dir=Path.cwd() / ".runtime") as tmp:
            app = application(engine, Path(tmp))
            async with TestClient(TestServer(app)) as client:
                async def stop():
                    async with client.post("/shutdown", headers={"X-Photoshop-AI":"1"}) as response:
                        self.assertEqual(response.headers["Connection"], "close")
                        self.assertEqual(await response.json(), {"stopping": True})

                with patch.object(web.Response, "write_eof", delay_ack):
                    tasks = [asyncio.create_task(stop())]
                    try:
                        await asyncio.wait_for(ack_started.wait(), 2)
                        idle = asyncio.create_task(wait_for_idle(app[ACTIVITY], engine, 600))
                        tasks.append(idle)
                        await asyncio.sleep(0)
                        self.assertFalse(idle.done())
                    finally:
                        release_ack.set()
                        await asyncio.wait_for(asyncio.gather(*tasks), 2)

    async def test_shutdown_releases_the_listening_port_before_acknowledging(self):
        engine = Engine("http://127.0.0.1:8188")
        app = application(engine)
        runner = web.AppRunner(app)
        await runner.setup()
        try:
            site = web.TCPSite(runner, "127.0.0.1", 0)
            await site.start()
            app[ACTIVITY].site = site
            port = runner.addresses[0][1]
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            try:
                request = (f"POST /shutdown HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                           "X-Photoshop-AI: 1\r\nContent-Length: 0\r\n\r\n")
                writer.write(request.encode())
                await writer.drain()
                response = await asyncio.wait_for(reader.read(), 3)
                self.assertIn(b"HTTP/1.1 200", response)
                self.assertEqual(json.loads(response.split(b"\r\n\r\n", 1)[1]),
                                 {"stopping": True, "listener_closed": True})
                with self.assertRaises(ConnectionRefusedError):
                    await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), 3)
                await wait_for_idle(app[ACTIVITY], engine, 600)
                restarted = await asyncio.start_server(lambda reader, writer: writer.close(), "127.0.0.1", port)
                restarted.close()
                await restarted.wait_closed()
            finally:
                writer.close()
                await writer.wait_closed()
        finally:
            await runner.cleanup()

    def test_png_history_decodes_after_reading_header(self):
        from bridge.history import render
        raw = bytes([17, 38, 149, 255, 90, 71, 23, 127]) * 6
        archive = bytes(image_from_pixels(raw, 4, 3, 4).to_bytes())
        self.assertEqual(render("pixels", {"length": len(archive)}, archive), raw)
        self.assertEqual(result_pixels(Image.from_bytes(render("png", {"length": len(archive)}, archive))), raw)

    async def test_history_placement_matches_retained_job_and_psd_archive(self):
        raw=bytes([20,40,80,128])*4
        image=image_from_pixels(raw,2,2,4)
        archive=bytes(image.to_bytes())
        engine=Engine("http://127.0.0.1:8188")
        engine.jobs["saved"]=Job(2,2,state="done",image=image)
        with TemporaryDirectory(dir=Path.cwd() / ".runtime") as tmp:
            async with TestClient(TestServer(application(engine,Path(tmp))), headers={"X-Photoshop-AI":"1"}) as client:
                query={"placement":"2,2,4,4,1,1,3,2"}
                fresh=await client.get("/jobs/saved/placed-pixels",params=query)
                stored=await client.post("/history/placed-png",params={**query,"length":len(archive)},data=archive)
                self.assertEqual((fresh.status,stored.status),(200,200))
                self.assertEqual(stored.content_type,"image/png")
                result=Image.from_bytes(await stored.read())
                self.assertEqual(result.extent,Extent(3,2))
                self.assertEqual(await fresh.read(),result_pixels(result))

    async def test_live_preview_caps_the_display_size_but_keeps_the_full_result(self):
        extent = Extent(1536, 768)
        image = Image.create(extent, fill=0xFF224466)
        engine = Engine("http://127.0.0.1:8188")
        record = engine.jobs["live-frame"] = Job(*extent, state="done", image=image,
                                                 is_live=True, live_canvas=image)
        with TemporaryDirectory(dir=Path.cwd() / ".runtime") as tmp:
            async with TestClient(TestServer(application(engine, Path(tmp))), headers={"X-Photoshop-AI": "1"}) as client:
                preview = await client.get("/jobs/live-frame/live-preview")
                self.assertEqual(preview.status, 200)
                body = await preview.read()
                self.assertEqual(Image.from_bytes(body).extent, Extent(1024, 512))
                self.assertIsNone(record.live_canvas)
                self.assertEqual(await (await client.get("/jobs/live-frame/live-preview")).read(), body)
                original = await client.get("/jobs/live-frame/png")
                self.assertEqual(Image.from_bytes(await original.read()).extent, extent)

    async def test_inpaint_context_preserves_selection_within_transfer_budget(self):
        with TemporaryDirectory(dir=Path.cwd() / ".runtime") as tmp:
            app = application(Engine("http://127.0.0.1:8188"), Path(tmp))
            async with TestClient(TestServer(app), headers={"X-Photoshop-AI": "1"}) as client:
                base = dict(width=6000, height=4000, strength=1, plan=True, mode="add_object")

                def rectangle(value):
                    left, top, right, bottom = (value[key] for key in ("left", "top", "right", "bottom"))
                    return Bounds(left, top, right - left, bottom - top)

                large_selection = [1100, 950, 1750, 1600]
                cases = [
                    dict(mask=large_selection),
                    dict(mask=[0, 0, 2600, 2800]),
                    dict(width=12000, mask=[0, 1800, 5600, 1400]),
                    dict(mode="replace_background", mask=[0, 0, 4400, 4000],
                         inverse_bounds=[4400, 0, 1600, 4000]),
                ]
                for case in cases:
                    with self.subTest(case=case):
                        response = await client.post("/context", json=base | case)
                        self.assertEqual(response.status, 200, await response.text())
                        plan = await response.json()
                        selected = Bounds(*case.get("inverse_bounds", case["mask"]))
                        target, context = (rectangle(plan[key]) for key in ("target", "context"))
                        canvas = Bounds(0, 0, case.get("width", base["width"]), base["height"])
                        self.assertEqual(Bounds.restrict(selected, target), selected)
                        self.assertEqual(Bounds.restrict(target, context), target)
                        self.assertEqual(Bounds.restrict(context, canvas), context)
                        self.assertLessEqual(context.extent.pixel_count, MAX_PIXELS)
                        if case["mask"] == large_selection:
                            self.assertGreater(context.extent.pixel_count, target.extent.pixel_count)
                        self.assertEqual(plan["invert"], "inverse_bounds" in case)

                for changes, message in (
                    (dict(mask=[0, 0, 3000, 3000]), "请缩小重绘范围"),
                    (dict(mask=[100, 100, 256, 256], mode="replace_background",
                          inverse_bounds=[0, 0, 6000, 4000]), "请缩小重绘范围"),
                    (dict(mask=[0, 0, 256, 256], mode="custom", context="entire_image"), "「自动内容」"),
                    (dict(mask=[0, 0, 256, 256], mode="custom", context="layer_bounds",
                          layer_bounds=[0, 0, 3000, 3000]), "「自动内容」"),
                ):
                    with self.subTest(changes=changes):
                        response = await client.post("/context", json=base | changes)
                        self.assertEqual(response.status, 400)
                        self.assertIn(message, (await response.json())["error"])

    async def test_refine_over_http_and_websocket(self):
        style_checkpoint = "zavychromaxl_v80.safetensors"
        uploaded = {}
        sockets = {}
        def output(size):
            return bytes(image_from_pixels(bytes([15, 48, 120]) * size**2, size, size, 3).to_bytes())
        images = {"fixture": output(512), "upscaled": output(1024)}
        observed = []
        pending = []
        hold = False
        prompts = {}
        running = set()
        waiting = set()
        cancellations = []
        posted = asyncio.Queue()
        async def ws(request):
            socket = web.WebSocketResponse()
            await socket.prepare(request)
            sockets[request.query["clientId"]] = socket
            await socket.send_json({"type": "status", "data": {}})
            async for _ in socket:
                pass
            return socket

        async def endpoint(request):
            path = request.path
            if path == "/prompt":
                msg = await request.json()
                observed.append(msg["prompt"])
                key, socket = msg["prompt_id"], sockets[msg["client_id"]]
                if hold:
                    prompts[key] = msg
                    waiting.add(key)
                    posted.put_nowait(key)
                    return web.json_response({"prompt_id": key})
                result_id = "upscaled" if any(n["class_type"] == "ImageUpscaleWithModel" for n in msg["prompt"].values()) else "fixture"
                graph_output = next((n for n in msg["prompt"].values() if n["class_type"] == "FixtureOutput"), None)
                output_data = {"images":[{"source":"http","id":result_id}]}
                if graph_output:
                    output_data["text"] = [{"name":"颜色", "text":"蓝色", "content-type":"text/plain"}]
                    output_data["info"] = [{"name":"工作流结果", "batch_mode":"layers", "offset_x":2, "offset_y":3}]
                    output_data["images"] = ([{"source":"http","id":i} for i in ("fixture","upscaled")]
                                             if graph_output["inputs"]["images"] else [])
                async def finish():
                    for event, data in [
                        ("execution_start", {}), ("progress", {"value": 1, "max": 1}),
                        ("executed", {"node":"out","output":output_data}),
                        ("executing", {"node": None})]:
                        await socket.send_json({"type": event, "data": {"prompt_id": key, **data}})
                pending.append(asyncio.create_task(finish()))
                return web.json_response({"prompt_id": key})
            if path == "/queue":
                if request.method == "POST":
                    waiting.difference_update((await request.json())["delete"])
                    return web.json_response({})
                return web.json_response({"queue_running": [[0,k] for k in running],
                                          "queue_pending": [[0,k] for k in waiting]})
            if path.startswith("/api/jobs/") and path.endswith("/cancel"):
                key = path.split("/")[3]
                cancellations.append(key)
                if key in running:
                    running.remove(key)
                    await sockets[prompts[key]["client_id"]].send_json({
                        "type":"execution_interrupted","data":{"prompt_id":key}})
                    return web.json_response({"cancelled":True})
                cancelled = key in waiting
                waiting.discard(key)
                return web.json_response({"cancelled":cancelled})
            if path == "/system_stats":
                return web.json_response({"devices": [{"type": "cpu", "name": "fixture", "vram_total": 0}]})
            if path == "/object_info":
                # Node schemas are intentionally fixtures; numerics are tested by the graph tests.
                nodes = {name: {} for name in [
                    "ETN_LoadImageCache", "ETN_SaveImageCache", "CLIPTextEncode", "CheckpointLoaderSimple",
                    "VAEEncode", "VAEDecode", "KSamplerAdvanced", "EmptyLatentImage", "ImageScale",
                    "CFGGuider", "RandomNoise", "KSamplerSelect", "SamplerCustomAdvanced",
                    "BasicScheduler", "SplitSigmas", "AlignYourStepsScheduler", "RescaleCFG",
                    "ModelSamplingDiscrete", "ETN_NSFWFilter", "ImageBatch", "EmptySD3LatentImage", "LoraLoader", "LoraLoaderModelOnly",
                    "FixtureOutput", "ETN_KritaCanvas", "ETN_Parameter", "ETN_KritaSelection",
                    "DifferentialDiffusion", "ETN_ApplyMaskToImage", "ETN_AttentionMask", "ETN_BackgroundRegion", "ETN_DefineRegion",
                    "INPAINT_ColorMatch", "INPAINT_ExpandMask", "INPAINT_ShrinkMask", "ImageToMask", "MaskToImage",
                    "SetLatentNoiseMask", "ThresholdMask"]}
                nodes["CheckpointLoaderSimple"] = {"input": {"required": {"ckpt_name": [[style_checkpoint]]}}}
                nodes["UpscaleModelLoader"] = {"input": {"required": {"model_name": [["fixture.pth"]]}}}
                nodes["ImageUpscaleWithModel"] = {}
                return web.json_response(nodes)
            if path.endswith("/model_info/checkpoints"):
                return web.json_response({style_checkpoint: {"base_model": "sdxl"}})
            if path.endswith("/languages"):
                return web.json_response([])
            if path.startswith("/api/etn/image/"):
                if request.method == "PUT":
                    uploaded[path] = await request.read()
                else:
                    return web.Response(body=images[path.rsplit("/", 1)[-1]])
            return web.json_response({})

        fixture = web.Application()
        fixture.router.add_get("/ws", ws)
        fixture.router.add_route("*", "/{path:.*}", endpoint)
        async with TestServer(fixture) as remote:
            directory = TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / ".runtime")
            self.addCleanup(directory.cleanup)
            exchange = Path(directory.name)
            engine = Engine(str(remote.make_url("/")).rstrip("/"), workflow_folder=exchange/"workflows")
            async with TestClient(TestServer(application(engine, exchange)), headers={"X-Photoshop-AI": "1"}) as client:
                async with timeout(30):
                    rgba = bytes([17, 68, 119, 255, 0, 0, 0, 0])
                    preview = await client.post("/animation/preview?w=2&h=1&c=4", data=rgba)
                    self.assertEqual(preview.status, 200)
                    self.assertEqual(result_pixels(Image.from_bytes(await preview.read(), "PNG")), rgba)
                    invalid = await client.post("/animation/preview?w=2&h=1&c=4", data=rgba[:4])
                    self.assertEqual(invalid.status, 400)
                    r = await client.post("/connect")
                    self.assertEqual(r.status, 200, await r.text())
                    catalog = await r.json()
                    preset = next(s for s in catalog["styles"] if s["id"] == "built-in/digital-artwork-xl.json")
                    self.assertEqual((preset["checkpoint"], preset["sampler"], preset["steps"], preset["cfg"]),
                                     (style_checkpoint, "dpmpp_2m", 20, 7))
                    self.assertIsInstance(catalog["loras"], list)
                    self.assertEqual(len(preset["controls"]), 15)
                    self.assertTrue(catalog["large_canvas"])
                    full_canvas = dict(full_canvas=True, width=5658, height=2476, style=preset["id"], strength=.62)
                    r = await client.post("/context", json=full_canvas)
                    self.assertEqual(r.status, 200, await r.text())
                    dims = await r.json()
                    self.assertLessEqual(dims["width"] * dims["height"], MAX_PIXELS)
                    r = await client.post("/context", json=full_canvas | {"width":16384})
                    self.assertEqual(r.status, 400)
                    self.assertFalse(observed)
                    parts = [dict(kind="region", layer=i+1, x=i*2, y=0, width=2, height=2, components=1, prompt="")
                             for i in range(2)]
                    mask_packet = packet(dict(width=4, height=2, components=0, prompt="", negative="", style="",
                                              strength=1, layers=parts), bytes([255])*8)
                    segmentation = await client.post("/segmentation/pixels", data=mask_packet)
                    self.assertEqual(segmentation.status, 200)
                    self.assertEqual(await segmentation.read(), (bytes([255,255,255,255])*2 + bytes([255,0,0,255])*2)*2)
                    self.assertFalse(observed)
                    graph = {"4":{"class_type":"FixtureOutput","inputs":{"canvas":["1",0],"seed":["1",3],"images":["2",0]}},
                             "2":{"class_type":"ETN_Parameter","inputs":{"name":"图像","type":"toggle","default":True}},
                             "1":{"class_type":"ETN_KritaCanvas","inputs":{}}}
                    saved = await client.post("/workflows",json={"id":"工作流测试","graph":graph})
                    self.assertEqual(saved.status,200,await saved.text())
                    entry = await saved.json()
                    choices = await (await client.get("/workflows")).json()
                    self.assertEqual(choices,[{"id":entry["id"],"source":"local"}])
                    selected = await (await client.post("/workflows/describe",json=choices[0])).json()
                    self.assertEqual(selected["revision"],entry["revision"])
                    for with_images in [True, False]:
                        graph_spec = choices[0] | {"revision":entry["revision"], "params":{"图像":with_images}}
                        embedded = b""
                        if not with_images:
                            graph_spec.update(source="document",id="仅存在于测试文档")
                            described=await client.post("/workflows/describe",json=graph_spec | {"graph":graph})
                            self.assertEqual(described.status,200)
                            self.assertEqual((await described.json())["revision"],entry["revision"])
                            embedded=json.dumps(graph).encode()+bytes([32])*65536
                        header = dict(width=8,height=8,components=3,style="",prompt="",negative="",strength=1,
                                      seed=42,workflow=graph_spec)
                        if embedded:
                            missing=await client.post("/jobs",data=packet(header,bytes([7,15,33])*64))
                            self.assertEqual(missing.status,400)
                            header["graph_bytes"]=len(embedded)
                        submitted = await client.post("/jobs",data=packet(header,embedded+bytes([7,15,33])*64))
                        self.assertEqual(submitted.status,202,await submitted.text())
                        path = "/jobs/" + (await submitted.json())["id"]
                        while (state := await (await client.get(path)).json())["state"] in ("queued","running"):
                            await asyncio.sleep(.03)
                        self.assertEqual(state["state"],"done",state)
                        info = state["workflow"]
                        self.assertEqual(info["text"]["out"]["text"],"蓝色")
                        self.assertEqual((info["name"],info["batch_mode"],info["offset"]),("工作流结果","layers",[2,3]))
                        self.assertEqual(info["images"],[[512,512],[1024,1024]] if with_images else [])
                        if with_images:
                            second = await client.get(path + "/pixels?index=1")
                            self.assertEqual(await second.read(),bytes([15,48,120,255])*1024**2)
                            placed = await client.get(path+"/graph-png?index=1&width=8&height=8")
                            self.assertEqual(placed.status,200,await placed.text() if placed.status!=200 else "")
                            pixels = result_pixels(Image.from_bytes(await placed.read(),"PNG"))
                            self.assertEqual(pixels, b"".join(bytes([15,48,120,255]) if x>=2 and y>=3 else bytes(4)
                                                              for y in range(8) for x in range(8)))
                            # Render the same result from the document bytes without referring to a job ID.
                            archive=await (await client.get(path+"/archive?index=1")).read()
                            restored=await client.post("/history/pixels?length="+str(len(archive)),data=archive)
                            self.assertEqual(restored.status,200)
                            self.assertEqual(await restored.read(),result_pixels(Image.from_bytes(archive)))
                            invalid=await client.post("/history/pixels?length=4",data=b"none")
                            self.assertEqual(invalid.status,400)
                            composed=await client.post(path+"/history-image?index=1&w=8&h=8&c=3",data=bytes([51,26,17])*64)
                            self.assertEqual(composed.status,200)
                            pixels=result_pixels(Image.from_bytes(await composed.read(),"PNG"))
                            self.assertEqual(pixels,b"".join(bytes([15,48,120,255]) if x>=2 and y>=3 else bytes([51,26,17,255])
                                                             for y in range(8) for x in range(8)))
                        else:
                            self.assertEqual((await client.get(path+"/png")).status,409)
                        out = next(n for n in observed[-1].values() if n["class_type"] == "FixtureOutput")
                        self.assertEqual((out["inputs"]["images"],out["inputs"]["seed"]),(with_images,42))
                    self.assertEqual((await client.delete("/workflows",json=choices[0])).status,204)
                    meta = dict(width=512, height=512, components=3, style="built-in/digital-artwork-xl.json",
                                prompt="hills", negative="", strength=.5)
                    r = await client.post("/jobs", data=packet(meta, bytes(512*512*3)))
                    self.assertEqual(r.status, 202, await r.text())
                    path = "/jobs/" + (await r.json())["id"]
                    while True:
                        state = await (await client.get(path)).json()
                        if state["state"] in ("done", "error"):
                            break
                        await asyncio.sleep(.03)
                    self.assertEqual(state["state"], "done", state)
                    self.assertEqual(state["metadata"]["prompt"],"hills")
                    self.assertEqual(state["metadata"]["style"],meta["style"])
                    self.assertEqual(state["metadata"]["checkpoint"],style_checkpoint)
                    self.assertEqual(state["metadata"]["strength"],.5)
                    self.assertIsInstance(state["timestamp"],int)
                    job = engine.jobs[path.split("/")[-1]]
                    job.touched -= 2000
                    engine.expire()
                    retained = await (await client.get("/jobs")).json()
                    self.assertIn(path.split("/")[-1], retained["ids"])
                    self.assertTrue(uploaded)
                    self.assertTrue(observed)
                    pixels = await (await client.get(path + "/pixels")).read()
                    self.assertEqual(pixels, bytes([15, 48, 120, 255]) * 512**2)
                    preview = await client.get(path + "/preview")
                    self.assertEqual(preview.content_type, "image/png")
                    png = await client.get(path + "/png")
                    self.assertEqual(png.content_type, "image/png")
                    self.assertEqual((await png.read())[:8], bytes.fromhex("89504e470d0a1a0a"))
                    self.assertEqual((await client.delete(path)).status, 204)
                    self.assertEqual((await client.get(path)).status, 404)
                    # Advertise the sampler LoRA only in this isolated fixture.
                    engine.client.models.loras.append("hyper")
                    for quality in ("fast", "quality"):
                        frame = meta | {"animation_quality":quality, "seed":42, "document":7}
                        r = await client.post("/jobs", data=packet(frame, bytes(512*512*3)))
                        self.assertEqual(r.status, 202, await r.text())
                        receipt = await r.json()
                        self.assertEqual(receipt["jobs"][0]["seed"],42)
                        frame_path = "/jobs/" + receipt["id"]
                        while (status := await (await client.get(frame_path)).json())["state"] in ("queued","running"):
                            await asyncio.sleep(.03)
                        self.assertEqual(status["state"],"done",status)
                        self.assertEqual("hyper" in str(observed[-1]),quality=="fast")
                        self.assertFalse(engine.jobs[receipt["id"]].is_live)
                        self.assertEqual(await (await client.get(frame_path+"/pixels")).read(),pixels)
                        self.assertEqual((await client.delete(frame_path)).status,204)
                    r = await client.post("/jobs", data=packet(meta | {"live":True, "seed":42}, bytes(512*512*3)))
                    self.assertEqual(r.status, 202, await r.text())
                    live_path = "/jobs/" + (await r.json())["id"]
                    while (status := await (await client.get(live_path)).json())["state"] in ("queued","running"):
                        await asyncio.sleep(.03)
                    self.assertEqual(status["state"], "done", status)
                    self.assertIn("hyper", str(observed[-1]))
                    preview = await client.get(live_path+"/live-preview")
                    self.assertEqual(preview.content_type, "image/png")
                    self.assertEqual((await preview.read())[:8], bytes.fromhex("89504e470d0a1a0a"))
                    self.assertEqual(await (await client.get(live_path+"/pixels")).read(), pixels)
                    expanded = await client.get(live_path+"/live-png?width=520&height=518&x=5&y=3")
                    self.assertEqual(expanded.status,200)
                    rgba = result_pixels(Image.from_bytes(await expanded.read(),"PNG"))
                    self.assertEqual(rgba[:4],bytes(4))
                    self.assertEqual(rgba[(3*520+5)*4:][:4],pixels[:4])
                    recording = dict(source="C:/art/example.psd", document=0, width=520, height=518, x=5, y=3)
                    replies = await asyncio.gather(*(client.post(live_path+"/record",json=recording) for _ in range(2)))
                    self.assertEqual(sorted(r.status for r in replies),[200,201])
                    receipt = await replies[0].json()
                    self.assertEqual(receipt,await replies[1].json())
                    self.assertEqual((receipt["index"],receipt["file"]),(0,"frame-000000000.png"))
                    folder = exchange / receipt["folder"]
                    self.assertEqual(result_pixels(Image.from_bytes((folder / receipt["file"]).read_bytes(),"PNG")),rgba)
                    self.assertEqual((await client.post(live_path+"/record",json=recording | {"x":4})).status,400)
                    self.assertEqual((await client.post(live_path+"/record",json=recording | {"document":9})).status,400)
                    self.assertEqual(len(list(folder.iterdir())),1)
                    rect = await client.post("/context",json=dict(width=1024,height=1024,mask=[330,300,160,72],mode="fill",
                                                                 live=True,region=True,plan=True,sd15=False,strength=.3))
                    bounds = await rect.json()
                    self.assertEqual(bounds["right"]-bounds["left"],800)
                    self.assertEqual(bounds["bottom"]-bounds["top"],800)
                    self.assertEqual((await client.delete(live_path)).status, 204)
                    region = dict(kind="region",layer=7,x=128,y=128,width=256,height=256,components=1,
                                  bytes=256**2,weight=.5,prompt="a lake")
                    r = await client.post("/jobs",data=packet(meta | {"live":True,"seed":42,"live_region":7,
                        "layers":[region]}, bytes(512*512*3)+bytes([192])*256**2))
                    self.assertEqual(r.status,202,await r.text())
                    regional_path = "/jobs/"+(await r.json())["id"]
                    while (status := await (await client.get(regional_path)).json())["state"] in ("queued","running"):
                        await asyncio.sleep(.03)
                    self.assertEqual(status["state"],"done",status)
                    self.assertIn("SetLatentNoiseMask",str(observed[-1]))
                    next_frame = await client.post(regional_path+"/record", json=recording)
                    self.assertEqual(next_frame.status,201,await next_frame.text())
                    self.assertEqual((await next_frame.json())["index"],1)
                    self.assertEqual((await client.delete(regional_path)).status,204)
                    options = {"model": "fixture.pth", "factor": 2, "refine": False, "overlap": -1,
                               "guidance": .5, "use_prompt": False}
                    r = await client.post("/jobs", data=packet(meta | {"upscale": options, "style": ""},
                                                                bytes(512*512*3)))
                    self.assertEqual(r.status, 202, await r.text())
                    up = await r.json()
                    self.assertEqual((up["width"], up["height"]), (1024, 1024))
                    path = "/jobs/" + up["id"]
                    while (status := await (await client.get(path)).json())["state"] in ("queued", "running"):
                        await asyncio.sleep(.03)
                    self.assertEqual(status["state"], "done", status)
                    self.assertEqual(len(await (await client.get(path + "/pixels")).read()), 1024*1024*4)
                    await asyncio.gather(*pending)

                    hold = True
                    async def enqueue(doc, **settings):
                        request = meta | {"document":doc, "components":0, "strength":1} | settings
                        response = await client.post("/jobs", data=packet(request))
                        self.assertEqual(response.status, 202, await response.text())
                        return (await response.json())["jobs"]

                    jobs = await enqueue(1, batches=3, seed=0, resolution=.8)
                    first, second, third = [j["id"] for j in jobs]
                    self.assertEqual([j["seed"] for j in jobs], [0,1,2])
                    self.assertEqual(await posted.get(), first)
                    noise = next(n["inputs"] for n in prompts[first]["prompt"].values() if n["class_type"] == "RandomNoise")
                    self.assertEqual(noise["noise_seed"], 0)
                    running.add(first)
                    waiting.remove(first)
                    await sockets[prompts[first]["client_id"]].send_json({"type":"execution_start","data":{"prompt_id":first}})
                    self.assertEqual(await posted.get(), second)
                    other, = await enqueue(2)
                    priority, = await enqueue(2, front=True)
                    replacement, = await enqueue(1, replace=[first, second, third, other["id"]])
                    self.assertEqual(await posted.get(), priority["id"])
                    states = (await (await client.get("/jobs")).json())["jobs"]
                    self.assertEqual([states[k]["state"] for k in [first, second, third, other["id"], replacement["id"]]],
                                     ["running","cancelled","cancelled","queued","queued"])
                    cancel = await client.post("/jobs/" + first + "/cancel")
                    self.assertEqual(await cancel.json(), {"cancelled":True})
                    self.assertEqual(cancellations, [first])
                    self.assertEqual((await (await client.get("/jobs/" + first)).json())["state"], "cancelled")
                    cancel = await client.post("/jobs/" + first + "/cancel")
                    self.assertEqual(await cancel.json(), {"cancelled":False})
                    self.assertEqual((await client.post("/jobs/foreign/cancel")).status, 404)
