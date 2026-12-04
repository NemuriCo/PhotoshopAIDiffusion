const test = require("node:test");
const assert = require("node:assert/strict");
const { apply, unpackPixels, imagingAPI } = require("../dist/plugin/host.js");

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
