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
  focus() {}
}
test("offline startup, reconnect and style changes work without requesting PNG folder access", async () => {
  const html = readFileSync("dist/plugin/index.html", "utf8");
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  const document = Object.assign(new Element(), {
    getElementById: id => elements[id], createElement: () => new Element()
  });
  const host = {app: {version: "24.7", documents: {length: 0}}, action: {}};
  const catalog = {generation_modes:true,queue:true,recentStyles:["two"],recentStylesCount:4,initialStyle:{id:"one",name:"One",icon:"sd-version-xl"},
    models: ["a", "b"], loras: [], upscalers: ["real-upscaler.pth"], styles: [
    {id: "one", icon:"sd-version-xl", name: "One", sampler: "euler", scheduler: "normal", steps: 10, cfg: 4, controls:{reference:{supported:true}}},
    {id: "two", icon:"sd-version-flux-2", name: "Two", sampler: "dpmpp_2m", scheduler: "karras", steps: 20, cfg: 7, controls:{reference:{supported:true}}}
  ]};
  const calls = [];
  let offline = true;
  async function fetch(url) {
    const path = new URL(url).pathname; calls.push(path);
    if (offline) throw Error("ECONNREFUSED");
    const data = {"/health": {exchange: "folder", bridge:"0.5.0"}, "/connect": catalog, "/jobs": {ids: []}}[path];
    assert.ok(data);
    return { ok: true, json: async () => data };
  }
  const styleEditor = {};
  runInNewContext(readFileSync("dist/plugin/style-editor.js", "utf8"), {document, exports: styleEditor});
  const upscale = {};
  runInNewContext(readFileSync("dist/plugin/upscale.js", "utf8"), {document, exports: upscale});
  const queue = {};
  runInNewContext(readFileSync("dist/plugin/queue.js", "utf8"), {document, exports: queue});
  const generation = {};
  runInNewContext(readFileSync("dist/plugin/generation.js","utf8"),{document,exports:generation});
  const modules = {"./generation.js":generation,"./queue.js": queue,
    "photoshop": host, "uxp": {host: {version: "24.7", uiLocale: "en_US"}},
    "./zh-cn.json": {translations: {}}, "./host.js": require("../dist/plugin/host.js"),
    "./png-host.js": {chooseExchange: () => assert.fail("PNG access requested during connection")},
    "./style-editor.js": styleEditor, "./upscale.js": upscale
  };
  const picker = {};
  runInNewContext(readFileSync("dist/plugin/style-picker.js","utf8"),{document,exports:picker});
  modules["./style-picker.js"] = picker;
  const prompt = {};
  runInNewContext(readFileSync("dist/plugin/prompt.js","utf8"),{document,exports:prompt});
  modules["./prompt.js"] = prompt;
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
  assert.equal(elements.lang.value,"zh");
  elements.lang.value = "zh";
  elements.lang.handlers.change();
  assert.equal(elements.connect.textContent, "连接");
  offline = false;
  await elements.connect.handlers.click();
  assert.deepEqual(calls, ["/health", "/health", "/connect", "/jobs"]);
  assert.deepEqual(elements.styleMenu.children.map(o => o["data-style-id"] || o.role), ["two","separator","one"]);
  assert.match(elements.sampling.textContent, /euler/);
  elements.style.handlers.click();
  elements.styleMenu.children[0].handlers.click();
  assert.equal(elements.styleLabel.textContent,"Two ★");
  assert.equal(elements.styleIcon.src,"assets/sd-version-flux-2-dark.svg");
  assert.match(elements.sampling.textContent, /dpmpp_2m.*20.*CFG 7/);
  assert.equal(elements.generate.disabled, true); // no host document
  elements.workspace.handlers.click();
  assert.equal(elements.workspaceMenu.style.display, "flex");
  elements.chooseUpscale.handlers.click();
  assert.equal(elements.workspaceMenu.style.display, "none");
  assert.equal(elements.upscaler.value, "real-upscaler.pth");
  assert.equal(elements.upscaleOptions.style.display, "flex");
  assert.equal(elements.sourceRow.style.display, "none");
  elements.refineUpscale.checked = true;
  elements.refineUpscale.handlers.change();
  assert.equal(elements.tileOptions.style.display, "flex");
  assert.equal(elements.generateLabel.textContent, "放大");
});

test("styles follow the active document and recent stars follow accepted work", () => {
  const nodes = Object.fromEntries(["style","stylePicker","styleMenu","styleIcon","styleLabel"].map(id=>[id,new Element()]));
  const document = Object.assign(new Element(),{getElementById:id=>nodes[id],createElement:()=>new Element()});
  const values = new Map(), exports = {};
  const localStorage = {getItem:key=>values.get(key) ?? null,setItem:(key,value)=>values.set(key,value)};
  runInNewContext(readFileSync("dist/plugin/style-picker.js","utf8"),{document,exports,localStorage});
  const picker = new exports.StylePicker(()=>{});
  const styles = ["one","two","three"].map(id=>({id,name:id,icon:"sd-version-xl"}));
  const missing = {id:"missing",name:"Missing",icon:"warning"};
  picker.setDocument(12);
  picker.load(styles,["two"],2,missing);
  const choose = id => nodes.styleMenu.children.find(row=>row["data-style-id"]===id).handlers.click();
  assert.equal(nodes.styleMenu.children[0]["data-style-id"],"missing");
  choose("three");
  picker.setDocument(15);
  assert.equal(picker.value,"one");
  choose("two");
  picker.setDocument(12);
  assert.equal(picker.value,"three");
  assert.equal(nodes.styleLabel.textContent,"three");
  picker.used("three");
  assert.equal(nodes.styleLabel.textContent,"three ★");
  assert.deepEqual(JSON.parse(values.get("krita.recentStyles")),["three","two"]);
  assert.deepEqual(nodes.styleMenu.children.map(row=>row["data-style-id"] || row.role),["three","two","separator","one"]);
});

test("prompt resize retains text, uses the last visible editor and honors Shift+Enter", () => {
  const nodes = Object.fromEntries(["positive","negative","positiveField","negativeField","promptGrip","showNegative"].map(id=>[id,new Element()]));
  const document = Object.assign(new Element(),{getElementById:id=>nodes[id]});
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/prompt.js","utf8"),{document,exports});
  let activations = 0;
  exports.bindPrompt(()=>activations++);
  nodes.positive.value = "海岸";
  assert.equal(nodes.positive.style.height,"44px");
  nodes.promptGrip.handlers.pointerdown({button:0,pointerId:5,clientY:40,preventDefault() {}});
  document.handlers.pointermove({pointerId:4,clientY:74});
  assert.equal(nodes.positive.style.height,"44px");
  document.handlers.pointermove({pointerId:5,clientY:74});
  document.handlers.pointerup({pointerId:5});
  assert.equal(nodes.positive.style.height,"78px");
  assert.equal(nodes.positive.value,"海岸");
  nodes.showNegative.checked = true; nodes.showNegative.handlers.change();
  assert.equal(nodes.negativeField.children.at(-1),nodes.promptGrip);
  nodes.negative.handlers.keydown({key:"Enter",shiftKey:true,isComposing:true});
  nodes.positive.handlers.keydown({key:"Enter",shiftKey:true,preventDefault() {}});
  assert.equal(activations,1);
});

test("queue settings keep the original Chinese entries and replacement is document-scoped", () => {
  const html = readFileSync("dist/plugin/index.html","utf8");
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  const document = {getElementById:id=>elements[id],createElement:()=>new Element()};
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/queue.js","utf8"),{document,exports});
  const dict = JSON.parse(readFileSync("dist/plugin/zh-cn.json","utf8")).translations;
  const queue = new exports.QueueOptions((zh,en)=>dict[en] || zh, assert.fail);
  const jobs = [[1,"queued","first"],[1,"running","active"],[2,"queued","other"]]
    .map(([id,state,key])=>({id:key,state,frame:{id}}));
  queue.refresh(1,"zh",true,jobs);
  assert.deepEqual(elements.enqueue.children.map(x=>x.textContent),["at the Back","in Front (new jobs first)","Replace Queue"].map(k=>dict[k]));
  elements.fixedSeed.checked = true; elements.seed.value = "0"; elements.batches.value = "3";
  elements.enqueue.value = "replace"; elements.enqueue.handlers.change();
  const options = queue.settings(1,true,jobs);
  assert.equal(options.seed,0); assert.equal(options.batches,3);
  assert.deepEqual([...options.replace],["first"]);
  queue.refresh(2,"zh",true,jobs);
  assert.equal(queue.settings(2,true,jobs).seed,undefined);
  queue.refresh(1,"zh",false,jobs);
  assert.equal(elements.seed.value,"0"); assert.equal(queue.settings(1,false,jobs).batches,1);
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
