const test = require("node:test");
const assert = require("node:assert/strict");
const { apply, unpackPixels, imagingAPI, openUpscaledPixels } = require("../dist/plugin/host.js");

test("background replacement inverts feathered coverage in canvas coordinates", async () => {
  const {capture, inverseBounds} = require("../dist/plugin/host.js");
  const whole = {left:0,top:0,right:4,bottom:2};
  const selection = {left:0,top:0,right:2,bottom:2};
  const reading = (bounds, components, pixels) => ({sourceBounds:bounds,imageData:{
    width:bounds.right-bounds.left,height:bounds.bottom-bounds.top,componentSize:8,components,
    getData:async()=>pixels,dispose() {}
  }});
  const host = {app:{documents:[{}],activeDocument:{id:3,width:4,height:2}},
    action:{batchPlay:async()=>[{selection}]}, imaging:{
      getSelection:async()=>reading(selection,1,Uint8Array.of(255,127,255,255)),
      getPixels:async opts=>{assert.deepEqual(opts.sourceBounds,whole); return reading(whole,3,new Uint8Array(24));},
      putPixels() {},createImageDataFromBuffer() {}
    }};
  const frame = await capture(host,false,false,async original=>{
    assert.deepEqual(inverseBounds(original),[1,0,3,2]);
    return {target:whole,context:whole,invert:true};
  });
  assert.deepEqual(frame.selectionSize,[2,2]);
  assert.deepEqual([...frame.mask],[0,128,255,255,0,0,255,255]);
});

test("padded layer reads preserve RGB, alpha and canvas coordinates", async () => {
  let disposed = 0;
  const result = await unpackPixels({ sourceBounds: {left: 7, top: 4}, imageData: {
    width: 1, height: 1, componentSize: 8, components: 3,
    getData: async () => Uint8Array.of(9, 30, 60), dispose: () => disposed++
  }}, {left: 6, top: 4, right: 8, bottom: 5}, false);
  assert.deepEqual([...result.pixels], [0, 0, 0, 0, 9, 30, 60, 255]);
  assert.equal(disposed, 1);
});

test("apply uses the captured selection opacity and offset; write failure rolls back", async () => {
  let deleted = false, disposed = false, values;
  const host = { app: {activeDocument: { id: 9, width: 8, height: 10,
    createLayer: async () => ({id: 22, delete: async () => {deleted = true;}}) }},
    core: {executeAsModal: fn => fn()}, imaging: {getPixels() {},
      createImageDataFromBuffer: async data => {values = [...data]; return {dispose() { disposed = true; }};},
      putPixels: async options => {assert.deepEqual(options.targetBounds, {left: 2, top: 3}); throw Error("write failed");}
    }};
  await assert.rejects(apply(host, {id: 9, docWidth: 8, docHeight: 10, width: 2, height: 1,
    area: {left: 2, top: 3}, mask: Uint8Array.of(0,128)}, Uint8Array.of(1,2,3,255,4,5,6,127), "AI"), /write failed/);
  assert.deepEqual(values, [1,2,3,0,4,5,6,64]);
  assert.ok(deleted && disposed);
});

test("capability detection refuses a partial imaging API", () => {
  assert.throws(() => imagingAPI({app: {version:"24.0"}, imaging: {getPixels(){}}}), /24.0/);
});

test("upscaling writes only to the new document and cleans up a failed write", async () => {
  const frame = {id: 9, docWidth: 3, docHeight: 2};
  let disposed = 0, closed = 0, writes = 0, fail = false;
  const host = {app: {activeDocument: {id: 9, width: 3, height: 2, resolution: 240},
    async createDocument(options) {
      assert.equal(options.width, 6); assert.equal(options.height, 4);
      assert.equal(options.profile, "sRGB IEC61966-2.1"); assert.equal(options.resolution, 240);
      return {id: 44, activeLayers: [{id: 3}], closeWithoutSaving: async () => {closed++;}};
    }}, constants: {NewDocumentMode: {RGB: "RGB"}, DocumentFill: {TRANSPARENT: "transparent"}},
    core: {executeAsModal: fn => fn()}, imaging: {getPixels() {},
      createImageDataFromBuffer: async () => ({dispose: () => disposed++}),
      putPixels: async ({documentID, layerID}) => {
        assert.equal(documentID, 44); assert.equal(layerID, 3); writes++;
        if (fail) throw Error("write failed");
      }}};
  const run = () => openUpscaledPixels(host, frame, new Uint8Array(6*4*4), 6, 4, "2×");
  await run();
  fail = true; await assert.rejects(run(), /write failed/);
  host.app.activeDocument.id = 10;
  await assert.rejects(run(), /original document/);
  assert.deepEqual([writes, disposed, closed], [2, 3, 1]);
});
