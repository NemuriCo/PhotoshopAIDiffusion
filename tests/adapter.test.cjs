const test = require("node:test");
const assert = require("node:assert/strict");
const { apply, unpackPixels, imagingAPI, writeUpscaledPixels } = require("../dist/plugin/host.js");

test("background replacement inverts feathered coverage in canvas coordinates", async () => {
  const {capture, inverseBounds} = require("../dist/plugin/host.js");
  let modal = false;
  const commands = [];
  const core = {async executeAsModal(fn,{commandName}) {
    assert.equal(modal,false); modal=true; commands.push(commandName);
    try { return await fn(); } finally { modal=false; }
  }};
  const whole = {left:0,top:0,right:4,bottom:2};
  const selection = {left:0,top:0,right:2,bottom:2};
  const reading = (bounds, components, pixels) => ({sourceBounds:bounds,imageData:{
    width:bounds.right-bounds.left,height:bounds.bottom-bounds.top,componentSize:8,components,
    getData:async()=>{assert.equal(modal,true); return pixels;},dispose() {assert.equal(modal,true);}
  }});
  const host = {app:{documents:[{}],activeDocument:{id:3,width:4,height:2}},
    core, action:{batchPlay:async()=>[{selection}]}, imaging:{
      getSelection:async()=>{assert.equal(modal,true); return reading(selection,1,Uint8Array.of(255,127,255,255));},
      getPixels:async opts=>{assert.equal(modal,true); assert.deepEqual(opts.sourceBounds,whole); return reading(whole,3,new Uint8Array(24));},
      putPixels() {},createImageDataFromBuffer() {}
    }};
  const frame = await capture(host,false,false,async original=>{
    assert.equal(modal,false);
    assert.deepEqual(inverseBounds(original),[1,0,3,2]);
    return {target:whole,context:whole,invert:true};
  });
  assert.deepEqual(frame.selectionSize,[2,2]);
  assert.deepEqual([...frame.mask],[0,128,255,255,0,0,255,255]);
  assert.equal(commands.length,2);
  assert.equal(modal,false);
});

test("large Photoshop documents budget the actual native crop before reading any image", async () => {
  const {capture,frameBounds} = require("../dist/plugin/host.js");
  const {captureGraph} = require("../dist/plugin/graph-host.js");
  const {capturePng} = require("../dist/plugin/png-host.js");
  const doc={id:8,width:4096,height:2304};
  const whole={left:0,top:0,right:doc.width,bottom:doc.height};
  const region={left:3900,top:2000,right:3916,bottom:2032};
  const reads=[];
  let selection;
  function read(bounds,components) {
    reads.push(bounds);
    assert.deepEqual(bounds,region);
    return {sourceBounds:bounds,imageData:{width:16,height:32,componentSize:8,components,
      getData:async()=>new Uint8Array(16*32*components).fill(127),dispose(){}}};
  }
  const host={app:{documents:[doc],activeDocument:doc},core:{executeAsModal:fn=>fn()},action:{batchPlay:async()=>[{selection}]},
    imaging:{getPixels:async({sourceBounds})=>read(sourceBounds,4),getSelection:async({sourceBounds})=>read(sourceBounds,1),
      putPixels(){},createImageDataFromBuffer(){}}};
  assert.deepEqual((await frameBounds(host)).frame.area,whole);
  for(const readPixels of [false,true]) await assert.rejects(capture(host,readPixels),/8 Mi/);
  await assert.rejects(capturePng(host,true,false),/8 Mi/);
  await assert.rejects(capture(host,true,false,undefined,false,async()=>({...region,right:doc.width+1})),/文档范围/);
  assert.equal(reads.length,0);
  const frame=await capture(host,false,false,undefined,false,async()=>region);
  assert.deepEqual(frame.area,region);
  assert.equal(frame.pixels.length,16*32*4);
  selection=whole;
  await assert.rejects(capture(host,true),/8 Mi/);
  selection=region;
  await assert.rejects(captureGraph(host,true),/8 Mi/);
  assert.equal(reads.length,1);
  await assert.rejects(capture(host,true,false,async()=>({target:region,context:whole,invert:false})),/8 Mi/);
  assert.equal(reads.length,2);
  const masked=await capture(host,true,false,async()=>({target:region,context:region,invert:false}));
  assert.deepEqual(masked.context,region);
  assert.equal(masked.mask.length,16*32);
  assert.equal(reads.length,4);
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

test("applying a masked region writes source alpha once and commits the group in one history entry", async () => {
  const writes = [], history = [];
  const layer = {id:21}, group = {id:22,layers:[layer]};
  const doc = {id:9,width:8,height:10,layers:[group],
    createLayer:async()=>layer,createLayerGroup:async({fromLayers})=>{
      assert.deepEqual(fromLayers,[layer]);
      return group;
    }};
  const host = {app:{activeDocument:doc},core:{executeAsModal:fn=>fn({hostControl:{
    suspendHistory:async()=>1,resumeHistory:async(id,commit)=>history.push([id,commit]),
  }})},imaging:{
    getPixels(){},
    createImageDataFromBuffer:async(data,{components})=>({data:[...data],components,dispose(){}}),
    putPixels:async options=>writes.push(options),
    putLayerMask:async options=>writes.push(options),
  }};
  const frame={id:9,docWidth:8,docHeight:10,width:2,height:1,area:{left:2,top:3}};
  const pixels=Uint8Array.of(1,2,3,255,4,5,6,127);
  await apply(host,frame,pixels,"AI",undefined,undefined,undefined,{group:true,mask:true});
  assert.deepEqual(writes.map(({layerID,imageData,targetBounds})=>
    [layerID,imageData.components,imageData.data,targetBounds]),[
    [21,4,[1,2,3,255,4,5,6,255],{left:2,top:3}],
    [22,1,[255,127],{left:2,top:3}],
  ]);
  assert.deepEqual([...pixels],[1,2,3,255,4,5,6,127]);
  assert.deepEqual(history,[[1,true]]);
});

test("canvas previews preserve the active layer and are excluded from the next capture", async () => {
  const { CanvasPreview } = require("../dist/plugin/host.js");
  const base = {id:1,name:"Original"};
  let marker, offset, rejectLock=false;
  const doc = {id:7,width:10,height:8,layers:[base],activeLayers:[base],async createLayer({name}){
    let locked=false;
    const layer = {id:2,name,
      get allLocked(){return locked;},
      set allLocked(value){
        if(value && rejectLock)throw new Error("Lock is not currently available");
        locked=value;
      },
      move(relative){assert.equal(relative,base);doc.layers=[this,base];},
      async delete(){assert.equal(this.allLocked,false);doc.layers=doc.layers.filter(l=>l!==this);}
    };
    this.layers.push(layer);
    this.activeLayers=[layer];
    return layer;
  }};
  const host={app:{activeDocument:doc,documents:[doc]},core:{executeAsModal:fn=>fn()},
    action:{batchPlay:async commands=>Promise.all(commands.map(async command=>{
      const layer=doc.layers.find(l=>l.id===command._target[0]._id);
      if(command._obj==="set")marker=command.to.json;
      if(command._obj==="select")doc.activeLayers=[layer];
      if(command._obj==="applyLocking"){
        if(!layer.allLocked)return {_obj:"error",message:"Lock is not currently available"};
        layer.allLocked=false;
      }
      if(command._obj==="delete")await layer.delete();
      return {generatorSettings:{photoshopAIDiffusionCanvasPreview:{json:marker}}};
    }))},
    imaging:{getPixels(){},async createImageDataFromBuffer(){return {dispose(){}};},
      async putPixels(options){offset=options.targetBounds;}}
  };
  const frame={id:doc.id,docWidth:10,docHeight:8,width:3,height:2,area:{left:2,top:3,right:5,bottom:5}};
  const preview=new CanvasPreview(host), bytes=()=>new Uint8Array(3*2*4);
  await preview.show(frame,"[Preview] Clouds",bytes);
  assert.deepEqual(offset,{left:2,top:3});
  assert.deepEqual(doc.activeLayers,[base]);
  assert.equal(doc.layers[0].allLocked,true);
  await preview.withoutPreview(async()=>assert.deepEqual(doc.layers,[base]));
  assert.equal(JSON.parse(marker),null);

  await preview.show(frame,"[Preview] Clouds",bytes);
  const reloaded=new CanvasPreview(host);
  await reloaded.recover(doc.id);
  assert.deepEqual(doc.layers,[base]);
  assert.equal(JSON.parse(marker),null);

  await preview.show(frame,"[Preview] Unlocked",bytes);
  doc.layers[0].allLocked=false;
  await preview.withoutPreview(async()=>assert.deepEqual(doc.layers,[base]));

  rejectLock=true;
  await assert.rejects(preview.show(frame,"[Preview] Failed lock",bytes),/Lock is not currently available/);
  assert.deepEqual(doc.layers,[base]);
  assert.deepEqual(doc.activeLayers,[base]);
  await preview.withoutPreview(async()=>assert.deepEqual(doc.layers,[base]));
  rejectLock=false;

  let start, finish;
  const downloading=new Promise(resolve=>{start=resolve;});
  const pending=new Promise(resolve=>{finish=resolve;});
  const slow=preview.show(frame,"[Preview] Stale",()=>{start();return pending;});
  await downloading;
  await preview.clear();
  assert.deepEqual(doc.layers,[base]);
  await preview.show(frame,"[Preview] Current",bytes);
  const current=doc.layers[0];
  finish(bytes());
  await slow;
  assert.equal(doc.layers[0],current);
  assert.equal(current.name,"[Preview] Current");
  await preview.clear();
});

test("upscaling writes only to the new document and cleans up a failed write", async () => {
  const target = {source: 9, size: {width: 6, height: 4}, name: "2×", destination: "new"};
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
  const run = () => writeUpscaledPixels(host, new Uint8Array(6*4*4), target);
  await run();
  host.app.activeDocument.width = 6;
  fail = true; await assert.rejects(run(), /write failed/);
  host.app.activeDocument.id = 10;
  await assert.rejects(run(), /original document/);
  assert.deepEqual([writes, disposed, closed], [2, 2, 1]);
});

test("applying an upscale resizes and writes in one reversible document history entry", async () => {
  const base = {id: 11}, doc = {
    id: 9, width: 3, height: 2, layers: [base],
    async resizeImage(width, height) { this.width = width; this.height = height; resizes++; },
    async createLayer({name}) { const layer = {id: 12, name}; this.layers.unshift(layer); return layer; }
  };
  let fail = false, resizes = 0, snapshot;
  const history = [];
  const geometryWrites=[];
  const host = {
    app: {activeDocument: doc}, core: {executeAsModal: fn => fn({hostControl: {
      suspendHistory: async options => {
        assert.deepEqual(options, {documentID: doc.id, name: "2×"});
        snapshot = {width: doc.width, height: doc.height, layers: [...doc.layers]};
        return 1;
      },
      resumeHistory: async (id, commit) => {
        assert.equal(id, 1);
        history.push(commit);
        if (!commit) Object.assign(doc, snapshot);
      }
    }})},
    imaging: {getPixels() {}, createImageDataFromBuffer: async () => ({dispose() {}}),
      putPixels: async ({documentID, layerID}) => {
        assert.equal(documentID, doc.id);
        assert.equal(layerID, doc.layers[0].id);
        assert.deepEqual([doc.width, doc.height], [6, 4]);
        if (fail) throw Error("write failed");
      }}
  };
  const run = (width = 3, height = 2) => writeUpscaledPixels(host, new Uint8Array(6*4*4),
    {source: doc.id, destination: "current", before: {width, height}, size: {width: 6, height: 4}, name: "2×",
      onResize:async resized=>geometryWrites.push([resized.width,resized.height,history.length])});
  fail = true;
  await assert.rejects(run(), /write failed/);
  assert.deepEqual([doc.width, doc.height, doc.layers], [3, 2, [base]]);
  fail = false;
  await run();
  await assert.rejects(run(), /画布尺寸已改变/);
  await run(6, 4);
  assert.deepEqual(history, [false, true, true]);
  assert.deepEqual(geometryWrites,[[6,4,1]]);
  assert.equal(resizes, 2);
  assert.ok(doc.layers.includes(base));
});

test("PNG import aligns the visible pixels to the crop and rejects a differently sized file", async () => {
  const {pngLayerImporter}=require("../dist/plugin/png-host.js");
  const area={left:120,top:18,right:220,bottom:68};
  const existing={id:1,kind:"pixel"}, shifts=[];
  const target={id:9,width:256,height:256,layers:[existing],activeLayers:[existing]};
  const imported={id:2,bounds:{left:91,top:108,right:151,bottom:143},
    translate:async(x,y)=>shifts.push([x,y])};
  let closed=0;
  const source={id:11,width:100,height:50,layers:[{bounds:{left:12,top:3,right:72,bottom:38}}],
    duplicateLayers:async()=>{target.layers.unshift(imported);target.activeLayers=[imported];},
    closeWithoutSaving:async()=>{closed++;}};
  const host={app:{documents:[target],activeDocument:target,open:async()=>source}};
  const read=pngLayerImporter(host,target);
  assert.equal((await read({},area)).id,imported.id);
  assert.deepEqual(shifts,[[41,-87]]);
  await assert.rejects(read({},{...area,right:219}),/尺寸不一致/);
  assert.equal(closed,2);
  assert.deepEqual(target.layers,[imported,existing]);
});
