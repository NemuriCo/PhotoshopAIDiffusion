"""Loopback protocol fixture. This test does not run a model or Photoshop."""
import asyncio
import unittest

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from bridge.engine import Engine, image_from_pixels
from bridge.server import application
from test_bridge import packet


class TransportTest(unittest.IsolatedAsyncioTestCase):
    async def test_refine_over_http_and_websocket(self):
        style_checkpoint = "zavychromaxl_v80.safetensors"
        uploaded = {}
        sockets = {}
        output = bytes(image_from_pixels(bytes([15, 48, 120]) * 512**2, 512, 512, 3).to_bytes())
        observed = []
        pending = []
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
                async def finish():
                    for event, data in [
                        ("execution_start", {}), ("progress", {"value": 1, "max": 1}),
                        ("executed", {"output": {"images": [{"source": "http", "id": "fixture"}]}}),
                        ("executing", {"node": None})]:
                        await socket.send_json({"type": event, "data": {"prompt_id": key, **data}})
                pending.append(asyncio.create_task(finish()))
                return web.json_response({"prompt_id": key})
            if path == "/system_stats":
                return web.json_response({"devices": [{"type": "cpu", "name": "fixture", "vram_total": 0}]})
            if path == "/object_info":
                # Node schemas are intentionally fixtures; numerics are tested by the graph tests.
                nodes = {name: {} for name in [
                    "ETN_LoadImageCache", "ETN_SaveImageCache", "CLIPTextEncode", "CheckpointLoaderSimple",
                    "VAEEncode", "VAEDecode", "KSamplerAdvanced", "EmptyLatentImage", "ImageScale",
                    "CFGGuider", "RandomNoise", "KSamplerSelect", "SamplerCustomAdvanced",
                    "BasicScheduler", "SplitSigmas", "AlignYourStepsScheduler", "RescaleCFG",
                    "ModelSamplingDiscrete", "ETN_NSFWFilter", "ImageBatch", "EmptySD3LatentImage"]}
                nodes["CheckpointLoaderSimple"] = {"input": {"required": {"ckpt_name": [[style_checkpoint]]}}}
                return web.json_response(nodes)
            if path.endswith("/model_info/checkpoints"):
                return web.json_response({style_checkpoint: {"base_model": "sdxl"}})
            if path.endswith("/languages"):
                return web.json_response([])
            if path.startswith("/api/etn/image/"):
                if request.method == "PUT":
                    uploaded[path] = await request.read()
                else:
                    return web.Response(body=output)
            return web.json_response({})

        fixture = web.Application()
        fixture.router.add_get("/ws", ws)
        fixture.router.add_route("*", "/{path:.*}", endpoint)
        async with TestServer(fixture) as remote:
            engine = Engine(str(remote.make_url("/")).rstrip("/"))
            async with TestClient(TestServer(application(engine)), headers={"X-Photoshop-AI": "1"}) as client:
                async with asyncio.timeout(30):
                    r = await client.post("/connect")
                    self.assertEqual(r.status, 200, await r.text())
                    catalog = await r.json()
                    preset = next(s for s in catalog["styles"] if s["id"] == "built-in/digital-artwork-xl.json")
                    self.assertEqual((preset["checkpoint"], preset["sampler"], preset["steps"], preset["cfg"]),
                                     (style_checkpoint, "dpmpp_2m", 20, 7))
                    self.assertIsInstance(catalog["loras"], list)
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
                    await asyncio.gather(*pending)
