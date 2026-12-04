const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { setTimeout: wait } = require("node:timers/promises");

// Event and HTTP contract tests on the built panel. Photoshop rendering is a separate check.
class Element {
  constructor() { this.handlers = {}; this.style = {}; this.children = []; this.value = ""; }
  set innerHTML(value) { assert.equal(value, ""); this.children = []; this.value = ""; }
  appendChild(child) { this.children.push(child); }
  addEventListener(event, fn) { this.handlers[event] = fn; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
}
test("offline startup, reconnect and style changes work without requesting PNG folder access", async () => {
  const html = readFileSync("dist/plugin/index.html", "utf8");
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  const document = Object.assign(new Element(), {
    getElementById: id => elements[id], createElement: () => new Element()
  });
  const host = {app: {version: "24.7", documents: {length: 0}}, action: {}};
  const catalog = {models: ["a", "b"], loras: [], upscalers: ["real-upscaler.pth"], styles: [
    {id: "one", name: "One", sampler: "euler", scheduler: "normal", steps: 10, cfg: 4, controls:{reference:{supported:true}}},
    {id: "two", name: "Two", sampler: "dpmpp_2m", scheduler: "karras", steps: 20, cfg: 7, controls:{reference:{supported:true}}}
  ]};
  const calls = [];
  let offline = true;
  async function fetch(url) {
    const path = new URL(url).pathname; calls.push(path);
    if (offline) throw Error("ECONNREFUSED");
    const data = {"/health": {exchange: "folder"}, "/connect": catalog, "/jobs": {ids: []}}[path];
    assert.ok(data);
    return { ok: true, json: async () => data };
  }
  const styleEditor = {};
  runInNewContext(readFileSync("dist/plugin/style-editor.js", "utf8"), {document, exports: styleEditor});
  const upscale = {};
  runInNewContext(readFileSync("dist/plugin/upscale.js", "utf8"), {document, exports: upscale});
  const modules = {
    "photoshop": host, "uxp": {host: {version: "24.7", uiLocale: "en_US"}},
    "./zh-cn.json": {translations: {}}, "./host.js": require("../dist/plugin/host.js"),
    "./png-host.js": {chooseExchange: () => assert.fail("PNG access requested during connection")},
    "./style-editor.js": styleEditor, "./upscale.js": upscale
  };
  const layerTools = {};
  runInNewContext(readFileSync("dist/plugin/conditioning.js", "utf8"), {document, exports: layerTools, require: id => modules[id]});
  modules["./conditioning.js"] = layerTools;
  runInNewContext(readFileSync("dist/plugin/panel.js", "utf8"), {
    require: id => modules[id], exports: {}, document, fetch, setTimeout, clearTimeout, console
  });
  await wait(0);
  assert.match(elements.status.textContent, /ECONNREFUSED/);
  assert.equal(elements.connect.disabled, false);
  assert.equal(elements.style.disabled, true);
  elements.lang.value = "zh";
  elements.lang.handlers.change();
  assert.equal(elements.connect.textContent, "连接");
  offline = false;
  await elements.connect.handlers.click();
  assert.deepEqual(calls, ["/health", "/health", "/connect", "/jobs"]);
  assert.deepEqual(elements.style.children.map(o => o.value), ["one", "two"]);
  assert.match(elements.sampling.textContent, /euler/);
  elements.style.value = "two";
  elements.style.handlers.change();
  assert.match(elements.sampling.textContent, /dpmpp_2m.*20.*CFG 7/);
  assert.equal(elements.generate.disabled, true); // no host document
  elements.workspace.value = "upscale";
  elements.workspace.handlers.change();
  assert.equal(elements.upscaler.value, "real-upscaler.pth");
  assert.equal(elements.upscaleOptions.style.display, "flex");
  assert.equal(elements.sourceRow.style.display, "none");
  elements.refineUpscale.checked = true;
  elements.refineUpscale.handlers.change();
  assert.equal(elements.tileOptions.style.display, "flex");
  assert.equal(elements.generate.textContent, "放大");
});

test("region capture keeps document bindings, layer offsets, alpha and stacking order", async () => {
  const ids = Object.fromEntries(["conditioning","addControl","addRegion","newRegionLayer"].map(id=>[id,new Element()]));
  const document = {getElementById: id => ids[id], createElement: () => new Element()};
  const modules = {"./host.js": require("../dist/plugin/host.js"), "./png-host.js": {}}, exports = {};
  runInNewContext(readFileSync("dist/plugin/conditioning.js","utf8"), {document,exports,require: id => modules[id]});
  const box = {left:4,top:3,right:8,bottom:5};
  const layers = [7,11].map(id => ({id, name:"layer " + id, kind:"pixel",bounds:box}));
  const doc = {id:50,layers,activeLayers:[layers[0]]};
  const reads = [];
  const host = {app:{activeDocument:doc},imaging:{createImageDataFromBuffer(){},putPixels(){},
    async getPixels({documentID,layerID,sourceBounds}) {
      reads.push([documentID,layerID]);
      return {sourceBounds,imageData:{componentSize:8,components:4,width:4,height:2,
        getData:async () => Uint8Array.from({length:32},(_,i)=>i%4===3?127:0),dispose(){}}};
    }}};
  const editor = new exports.ConditioningLayers(host, (_,en)=>en, ()=>assert.fail("unexpected preprocessing"));
  editor.setDocument(50);
  ids.addRegion.handlers.click();
  doc.activeLayers = [layers[1]]; ids.addRegion.handlers.click();
  const frame = {id:50,docWidth:20,docHeight:15,area:{left:2,top:1,right:18,bottom:14}};
  const result = await editor.capture(frame,true);
  assert.deepEqual(reads,[[50,11],[50,7]]);
  assert.equal(result[0].meta.x,2); assert.equal(result[0].meta.y,2);
  assert.deepEqual([...result[0].bytes],Array(8).fill(127));
  host.app.activeDocument = {id:51,layers:[],activeLayers:[]}; editor.setDocument(51);
  assert.equal(editor.hasLayers(51),false);
  host.app.activeDocument = doc; editor.setDocument(50);
  doc.layers = [layers[0]];
  await assert.rejects(editor.capture(frame,true), /missing/);
});

test("preprocessing binds the returned layer and respects a newer layer choice", () => {
  const ids = Object.fromEntries(["conditioning","addControl","addRegion","newRegionLayer"].map(id=>[id,new Element()]));
  const document = {getElementById: id => ids[id], createElement: () => new Element()};
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/conditioning.js","utf8"), {document,exports,require: () => ({})});
  const doc = {id:91, layers:[{id:2,name:"Sketch"},{id:4,name:"Ink"}]};
  doc.activeLayers = [doc.layers[0]];
  const requests = [];
  const editor = new exports.ConditioningLayers({app:{documents:[doc],activeDocument:doc}}, (_,en)=>en,
    (...args)=>requests.push(args), assert.fail);
  editor.setDocument(doc.id);
  editor.setModes({reference:{label:"Reference"},canny:{label:"Canny",supported:true,preprocessor:true}}, "en");
  ids.addControl.handlers.click();
  const row = () => ids.conditioning.children[0].children;
  const change = (field, value) => { field.value = value; field.handlers.change(); };
  change(row()[0],"canny");
  row().find(item=>item.textContent === "Generate control image").handlers.click();
  const [id,mode,bind] = requests[0];
  assert.equal(id,91); assert.equal(mode,"canny");
  doc.layers.unshift({id:8,name:"Canny result"});
  bind(8);
  assert.equal(row()[1].value,"8");
  row().find(item=>item.textContent === "Generate control image").handlers.click();
  change(row()[1],"4");
  requests[1][2](9);
  assert.equal(row()[1].value,"4");
});

test("PNG capture isolates nested layers in a copy and cleans up after export failure", async () => {
  let filesDeleted = 0, copiesClosed = 0, failExport = false;
  const file = {read: async () => Uint8Array.of(7,8).buffer, delete: async () => { filesDeleted++; }};
  const folder = {nativePath:"exchange",createFile:async () => file};
  const storage = {formats:{binary:Symbol()},localFileSystem:{getFolder:async () => folder}};
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/png-host.js","utf8"), {exports,require:id=>id==="uxp"?{storage}:{}});
  await exports.chooseExchange("exchange");
  const area = {left:1,top:2,right:5,bottom:7};
  const layers = [{id:1,visible:true},{id:2,visible:false,kind:"group",
    layers:[{id:3,visible:false},{id:4,visible:true}]}];
  const originalState = structuredClone(layers);
  const doc = {id:80,width:10,height:10,bitsPerChannel:"eight",colorProfileName:"sRGB IEC61966-2.1",layers,
    async duplicate() {
      const copyLayers = structuredClone(layers);
      return {layers:copyLayers,width:10,height:10,crop:async value=>assert.deepEqual(value,area),
        saveAs:{async png(entry,options,asCopy) {
          assert.equal(entry,file); assert.equal(asCopy,true);
          assert.deepEqual([...copyLayers,...copyLayers[1].layers].map(l=>l.visible),[false,true,true,false]);
          if (failExport) throw Error("export failed");
        }}, closeWithoutSaving:async () => { copiesClosed++; }};
    }};
  const host = {app:{activeDocument:doc},core:{executeAsModal:fn=>fn()},constants:{BitsPerChannelType:{EIGHT:"eight"}}};
  const capture = () => exports.readLayerPng(host,{id:80,docWidth:10,docHeight:10},3,[1,0],area);
  assert.deepEqual([...await capture()],[7,8]);
  failExport = true;
  await assert.rejects(capture(),/export failed/);
  assert.deepEqual(layers,originalState);
  assert.equal(copiesClosed,2); assert.equal(filesDeleted,2);
});
