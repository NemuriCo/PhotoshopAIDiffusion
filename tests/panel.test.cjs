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
  getAttribute(key) { return this[key]; }
  removeAttribute(key) { delete this[key]; }
  focus() {}
}
function mountPanel(host,fetch,overrides={}) {
  const html = readFileSync("dist/plugin/index.html", "utf8");
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  const document = Object.assign(new Element(), {
    body: new Element(), getElementById: id => elements[id], createElement: () => new Element()
  });
  const styleEditor = {};
  runInNewContext(readFileSync("dist/plugin/style-editor.js", "utf8"), {document, exports: styleEditor});
  const upscale = {};
  runInNewContext(readFileSync("dist/plugin/upscale.js", "utf8"), {document, exports: upscale});
  const queue = {};
  runInNewContext(readFileSync("dist/plugin/queue.js", "utf8"), {document, exports: queue});
  const generation = {};
  const modules = {"./region-thumbnails.js":require("../dist/plugin/region-thumbnails.js"),"./generation.js":generation,"./queue.js": queue,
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
  Object.assign(modules,overrides);
  const animation={};
  runInNewContext(readFileSync("dist/plugin/animation.js","utf8"),{document,exports:animation,require:id=>modules[id]});
  modules["./animation.js"]=animation;
  for(const name of ["graph-document","graph","graph-host","history","history-document"]){
    const module={};runInNewContext(readFileSync("dist/plugin/"+name+".js","utf8"),{document,exports:module,require:id=>modules[id],setTimeout,clearTimeout,btoa,atob});
    modules["./"+name+".js"]=module;
  }
  runInNewContext(readFileSync("dist/plugin/generation.js","utf8"),{document,exports:generation,require:id=>modules[id]});
  const live = {};
  runInNewContext(readFileSync("dist/plugin/live.js","utf8"),{document,exports:live,setTimeout});
  modules["./live.js"] = live;
  const layerTools = {};
  runInNewContext(readFileSync("dist/plugin/conditioning.js", "utf8"), {document, exports: layerTools, require: id => modules[id]});
  modules["./conditioning.js"] = layerTools;
  runInNewContext(readFileSync("dist/plugin/panel.js", "utf8"), {
    require: id => modules[id], exports: {}, document, fetch, btoa, setTimeout, clearTimeout, console
  });
  return elements;
}
const catalog = {recording:true,live:true,generation_modes:true,queue:true,recentStyles:["two"],recentStylesCount:4,initialStyle:{id:"one",name:"One",icon:"sd-version-xl"},
    models: ["a", "b"], loras: [], upscalers: ["real-upscaler.pth"], styles: [
    {id: "one", icon:"sd-version-xl", name: "One", sampler: "euler", scheduler: "normal", steps: 10, cfg: 4, controls:{reference:{supported:true}}},
    {id: "two", icon:"sd-version-flux-2", name: "Two", sampler: "dpmpp_2m", scheduler: "karras", steps: 20, cfg: 7, controls:{reference:{supported:true}}}
  ]};

test("document history retains full images within the upstream disk budget and serializes changes",async()=>{
  const {HistoryDocuments,archivedBody}=require("../dist/plugin/history-document.js");
  const properties={other:{json:"单独的属性"}};
  let reject=false;
  const host={action:{batchPlay:async ([op])=>{
    if(op._obj==="get")return [{generatorSettings:properties}];
    if(reject)return [{_obj:"error",message:"写入失败"}];
    properties[op.property]=op.to;return [{}];
  }},core:{executeAsModal:async fn=>fn()}};
  const rows=id=>[{id,name:id,settings:"",preview:"data:image/png;base64,AAAA",state:"done",
    frame:{id:1,docWidth:4,docHeight:4,width:2,height:2,components:3,area:{left:1,top:1,right:3,bottom:3}}}];
  const docs=new HistoryDocuments(host),a=rows("a"),b=rows("b"),c=rows("c");
  await Promise.all([docs.add(a,{0:"AQID"},7),docs.add(b,{0:"BAUG"},7)]);
  await docs.update(b[0],false);
  await docs.add(c,{0:"BwgJ"},7);
  const reopened=new HistoryDocuments(host),read=await reopened.read(2);
  assert.deepEqual(read.map(r=>[r.id,r.frame.id,!!r.used]),[["b",2,true],["c",2,false]]);
  assert.deepEqual([...new Uint8Array(archivedBody(reopened.image(read[0]),Uint8Array.of(42).buffer).data)],[4,5,6,42]);
  reject=true;await assert.rejects(reopened.update(read[0],true),/写入失败/);
  reject=false;await reopened.update(read[0],true);
  assert.deepEqual((await reopened.read(2)).map(r=>r.id),["c"]);assert.equal(properties.other.json,"单独的属性");
  await reopened.add(rows("oversize"),{0:"AAECAwQFBgc="},7);
  assert.deepEqual(await new HistoryDocuments(host).read(1),[]);
});

test("PSD graph settings serialize concurrent edits by document and keep failed writes retryable",async()=>{
  const {GraphDocuments}=require("../dist/plugin/graph-document.js");
  const storage=new Map(), writes=[];
  let reject=false,release;
  const gate=new Promise(r=>{release=r;});
  const host={app:{documents:[{id:1,name:"甲.psd"},{id:2,name:"乙.psd"}]},
    core:{executeAsModal:async cb=>{await gate;await cb();}},
    action:{batchPlay:async ([descriptor])=>{
      const id=descriptor._target[1]._id;
      if(descriptor._obj==="get")return [{generatorSettings:storage.get(id) || {}}];
      if(reject)return [{_obj:"error",message:"写入失败"}];
      assert.equal(descriptor.property,"photoshopAIDiffusion");
      writes.push(id);storage.set(id,{...storage.get(id),[descriptor.property]:descriptor.to});return [{}];
    }}};
  const docs=new GraphDocuments(host), state={version:1,params:{},mode:"regular",height:100};
  const jobs=[docs.write(1,state),docs.write(1,{...state,height:125}),docs.write(2,state)];
  release();await Promise.all(jobs);
  assert.equal(writes.filter(id=>id===1).length,1);
  assert.equal((await docs.read(1)).height,125);assert.equal((await docs.read(2)).height,100);
  reject=true;await assert.rejects(docs.write(1,state),/写入失败/);
  reject=false;await docs.write(1,state);assert.equal((await docs.read(1)).height,100);
  storage.set(2,{photoshopAIDiffusion:{json:JSON.stringify({...state,version:2})}});
  await assert.rejects(docs.read(2),/版本/);
});

test("generation settings recognize older PSDs and reject damaged state without replacing it",async()=>{
  const {generationSettings}=require("../dist/plugin/generation.js");
  const metadata={photoshopAIDiffusion:{json:"工作流数据"}};
  const writes=[];
  const host={core:{executeAsModal:work=>work()},action:{batchPlay:async([action])=>{
    if(action._obj==="get")return [{generatorSettings:metadata}];
    writes.push(action.property);metadata[action.property]=action.to;return [{}];
  }}};
  const docs=generationSettings(host);
  assert.equal(await docs.read(11),undefined);
  const state={version:1,state:{mode:"custom",fill:"border",editing:false,seamless:true,focus:false,context:"42"},
    root:["湖面","水印"],edit:["改成草地",""]};
  await docs.write(11,state);
  assert.deepEqual(await docs.read(11),state);
  assert.equal(metadata.photoshopAIDiffusion.json,"工作流数据");
  for(const invalid of [{...state,version:2},{...state,edit:["缺少负向词"]},
    {...state,state:{...state.state,context:"错误图层"}},{...state,state:{...state.state,mode:"constructor"}}]){
    const json=JSON.stringify(invalid);
    metadata.photoshopAIDiffusionGeneration.json=json;
    await assert.rejects(docs.read(11),/无法读取/);
    assert.equal(metadata.photoshopAIDiffusionGeneration.json,json);
  }
  assert.deepEqual(writes,["photoshopAIDiffusionGeneration"]);
});

test("custom workspace opens the configured loopback ComfyUI only on a button click", async () => {
  const boxes=new Map(), element=id=>{
    if(!boxes.has(id)) boxes.set(id,new Element());
    return boxes.get(id);
  };
  element("workspace").value="custom";
  const opened=[], errors=[], module={};
  const uxp={shell:{async openExternal(url){
    opened.push(url);
    element("workspace").value="generation";
    refresh(url);
    return "";
  }}};
  runInNewContext(readFileSync("dist/plugin/graph.js","utf8"),{exports:module,require:()=>uxp,
    document:{getElementById:element,createElement:()=>new Element(),body:new Element()},setTimeout});
  const graph=new module.GraphWorkspace(async path=>{
    assert.equal(path,"/workflows");
    return {json:async()=>[]};
  },(zh,en)=>en,()=>{},s=>errors.push(s),()=>{},async()=>false);
  const refresh=url=>graph.update(1,true,url,[],[],"zh",false,false);
  for(const url of ["http://127.0.0.1.evil.invalid","http://localhost@remote.invalid","https://localhost","http://127.0.0.1:8188/path"]){
    refresh(url); await wait(0);
    element("openComfy").handlers.click(); await wait(0);
  }
  assert.equal(errors.length,4);
  refresh("http://127.0.0.1:8188");
  assert.deepEqual(opened,[]);
  element("openComfy").handlers.click(); await wait(0);
  assert.deepEqual(opened,["http://127.0.0.1:8188"]);
});

test("offline startup, reconnect and style changes work without requesting PNG folder access", async () => {
  const host = {app: {version: "24.7", documents: {length: 0}}, action: {}};
  const calls = [];
  let offline = true;
  async function fetch(url) {
    const path = new URL(url).pathname; calls.push(path);
    if (offline) throw Error("ECONNREFUSED");
    const data = {"/health": {exchange: "folder", bridge:"0.5.0"}, "/connect": catalog, "/jobs": {ids: []}}[path];
    assert.ok(data);
    return { ok: true, json: async () => data };
  }
  const elements = mountPanel(host,fetch);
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
  assert.equal(elements.styleIcon.src,"assets/sd-version-flux-2-dark.png");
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

test("built live panel starts on click, revises the canvas, previews and applies only its last result", async () => {
  const area={left:0,top:0,right:2,bottom:2};
  const activeLayer={id:4,name:"画稿",bounds:area,kind:"pixel"};
  const doc={id:19,width:2,height:2,activeHistoryState:{id:1},activeLayers:[activeLayer],layers:[activeLayer],
    createLayer:async()=>({id:33,delete:async()=>{}})};
  const writes=[],packets=[],released=[];
  const host={app:{activeDocument:doc,documents:[doc],version:"24.7"},action:{batchPlay:async()=>[{}]},
    imaging:{getPixels:async()=>({sourceBounds:area,imageData:{width:2,height:2,components:4,componentSize:8,
      getData:async()=>new Uint8Array(16).fill(doc.activeHistoryState.id),dispose(){}}}),
      createImageDataFromBuffer:async bytes=>({bytes,dispose(){}}),putPixels:async opts=>writes.push(opts)},
    core:{executeAsModal:fn=>fn()}};
  const json = data=>({ok:true,json:async()=>data});
  const bytes = data=>({ok:true,arrayBuffer:async()=>Uint8Array.from(data).buffer});
  async function fetch(url,init={}) {
    const path=new URL(url).pathname;
    if (path==="/health") return json({exchange:"folder"});
    if (path==="/connect") return json(catalog);
    if (path==="/jobs" && init.method==="POST") {
      const body=Buffer.from(init.body),n=body.readUInt32BE();
      packets.push({meta:JSON.parse(body.subarray(4,4+n).toString()),pixels:[...body.subarray(4+n)]});
      return json({id:String(packets.length)});
    }
    if (path==="/jobs") return json({ids:[]});
    if (init.method==="DELETE") {released.push(path);return {ok:true};}
    if (path.endsWith("/live-preview")) return bytes([1,2,packets.length]);
    if (path.endsWith("/pixels")) return bytes(new Uint8Array(16).fill(77));
    if (/^\/jobs\/\d+$/.test(path)) return json({state:"done"});
    assert.fail("unexpected test request "+path);
  }
  const el=mountPanel(host,fetch);
  const until=async fn=>{
    for(let i=0;i<100;i++) {if(fn())return;await wait(10);}
    assert.fail("panel timeout: "+el.status.textContent);
  };
  await until(()=>!el.generate.disabled);
  el.chooseLive.handlers.click();
  await el.liveRecord.handlers.click();
  assert.match(el.status.textContent,/保存文档/);
  assert.equal(el.liveRecord["aria-pressed"],"false");
  el.liveSeed.value="42"; el.liveSeed.handlers.change();
  assert.equal(packets.length,0);
  el.livePlay.handlers.click();
  try {
    await until(()=>el.liveImage["data-job"]==="1");
    assert.equal(packets[0].meta.live,true);
    assert.equal(packets[0].meta.strength,.3);
    assert.equal(packets[0].meta.seed,42);
    assert.deepEqual(packets[0].pixels,Array(16).fill(1));
    doc.activeHistoryState.id=2;
    await until(()=>el.liveImage["data-job"]==="2");
    assert.deepEqual(packets[1].pixels,Array(16).fill(2));
    assert.deepEqual(released,["/jobs/1"]);
  } finally { if(el.livePlay["aria-pressed"]==="true") el.livePlay.handlers.click(); }
  await el.liveApply.handlers.click();
  await el.liveApplyLayer.handlers.click();
  assert.deepEqual(writes.map(w=>[w.layerID,w.replace]),[[4,false],[33,true]]);
  doc.activeHistoryState.id=3;
  await wait(140);
  assert.equal(packets.length,2);
});

test("recording starts playback and drains the last frame before importing; a failed import can be retried", async()=>{
  const area={left:0,top:0,right:2,bottom:2};
  const layer={id:4,name:"画稿",bounds:area,kind:"pixel"};
  const doc={id:5,path:"C:/art/work.psd",width:2,height:2,activeLayers:[layer],layers:[layer],activeHistoryState:{id:1}};
  const host={app:{activeDocument:doc,documents:[doc],version:"24.7"},action:{batchPlay:async()=>[{}]},
    imaging:{getPixels:async()=>({sourceBounds:area,imageData:{width:2,height:2,components:4,componentSize:8,
      getData:async()=>new Uint8Array(16),dispose(){}}}),createImageDataFromBuffer(){},putPixels(){}}};
  const json=data=>({ok:true,json:async()=>data});
  let count=0, importAttempts=0, releaseWrite, startedWrite;
  const writing=new Promise(resolve=>{startedWrite=resolve;});
  const released=new Promise(resolve=>{releaseWrite=resolve;});
  const fetch=async(url,init={})=>{
    const path=new URL(url).pathname;
    if (path==="/health") return json({exchange:"project-exchange"});
    if (path==="/connect") return json(catalog);
    if (path==="/jobs" && init.method==="POST") return json({id:String(++count)});
    if (path==="/jobs") return json({ids:[]});
    if (path==="/jobs/1") return json({state:"done"});
    if (path.endsWith("/live-preview")) return {ok:true,arrayBuffer:async()=>Uint8Array.of(55).buffer};
    if (path.endsWith("/record")) {
      assert.deepEqual(JSON.parse(init.body),{source:doc.path,document:5,width:2,height:2,x:0,y:0});
      startedWrite(); await released;
      return json({folder:"live-"+"3".repeat(64),file:"frame-000000000.png",index:0});
    }
    assert.fail(path);
  };
  const el=mountPanel(host,fetch,{"./png-host.js":{chooseExchange:async dir=>assert.equal(dir,"project-exchange")},
    "./recording.js":{importRecording:async(actualHost,take)=>{
      assert.equal(actualHost,host);
      assert.deepEqual(Array.from(take.frames,f=>f.index),[0]);
      if (++importAttempts===1) throw Error("timeline unavailable");
    }}});
  for (let i=0;i<100 && el.generate.disabled;i++) await wait(10);
  assert.equal(el.generate.disabled,false,el.status.textContent);
  el.chooseLive.handlers.click();
  await el.liveRecord.handlers.click();
  await Promise.race([writing,wait(1000).then(()=>{throw Error("录制未写帧 "+el.status.textContent);})]);
  assert.equal(el.liveRecord["aria-pressed"],"true");
  assert.equal(el.livePlay["aria-pressed"],"true");
  el.livePlay.handlers.click();
  assert.equal(el.liveRecord["aria-pressed"],"false");
  assert.equal(importAttempts,0);
  releaseWrite(); await wait(25);
  assert.match(el.status.textContent,/timeline unavailable/);
  await el.liveRecord.handlers.click();
  assert.equal(importAttempts,2);
  assert.equal(count,1);
});

test("timeline import positions only the new layers and rolls back a failed sequence",async()=>{
  const folderName="live-"+"a".repeat(64), path="C:/art/saved.psd";
  const frames=[7,8].map(index=>({index,folder:folderName,file:"frame-"+String(index).padStart(9,"0")+".png"}));
  const receipt={frames,path,document:2,width:11,height:13,prompt:"雨",exchange:{getEntry:async name=>{assert.equal(name,folderName);return folder;}}};
  const module={};
  const folder={getEntry:async name=>({name,read(){}})};
  runInNewContext(readFileSync("dist/plugin/recording.js","utf8"),{exports:module,require:()=>require("../dist/plugin/png-host.js")});
  const commands=[],history=[],groups=[],closed=[];
  let fail=false, nextId=20;
  const doc={id:2,width:11,height:13,path,layers:[],activeLayers:[],createLayerGroup:async options=>groups.push(options)};
  const host={app:{activeDocument:doc,documents:[doc],open:async file=>{
    const source={layers:[{}],width:11,height:13,duplicateLayers:async(layers,target)=>{
      assert.equal(target,doc);const layer={id:nextId++};doc.layers.unshift(layer);doc.activeLayers=[layer];return [{id:2}];},
      closeWithoutSaving:async()=>{host.app.activeDocument=doc;closed.push(file.name);}};
    host.app.activeDocument=source;return source;
  }},core:{executeAsModal:fn=>fn({hostControl:{suspendHistory:async()=>5,resumeHistory:async(id,commit)=>history.push(commit)}})},
  action:{batchPlay:async items=>items.map(item=>{
    commands.push(item);
    if (item._obj==="get") return {enabled:true,frameRate:23.976};
    return fail && item._obj==="moveOutTime" ? {_obj:"error",message:"写入失败"} : {};
  })}};
  await module.importRecording(host,receipt);
  assert.deepEqual(commands.filter(c=>c._obj==="moveAllTime").map(c=>[c.timeOffset.frame,c.timeOffset.frameRate]),[[7,23.976],[8,23.976]]);
  assert.deepEqual(commands.filter(c=>c._obj==="select").map(c=>c._target[0]._id),[20,21]);
  assert.equal(groups[0].name,"[Rec] 7-9: 雨");
  assert.equal(groups[0].fromLayers.length,2);
  assert.deepEqual(closed,frames.map(f=>f.file));
  fail=true;
  await assert.rejects(module.importRecording(host,receipt),/写入失败/);
  assert.deepEqual(history,[true,false]);
  assert.equal(groups.length,1);
});

test("live capture coalesces edits, ignores unchanged pixels and drains work on stop", async () => {
  const {LiveScheduler} = require("../dist/plugin/live.js");
  let revision=0, pixels=0, time=0, captures=0, concurrent=0;
  const inputs=[], starts=[];
  const scheduler=new LiveScheduler(()=>String(revision),async()=>{
    captures++;
    return {body:Uint8Array.of(pixels),location:"doc1"};
  }, async(packet,current)=>{
    assert.equal(++concurrent,1);
    starts.push(time); inputs.push(packet.body[0]);
    if (inputs.length===1) { time+=2000; revision++; }
    else { scheduler.stop(); assert.equal(current(),false); }
    concurrent--;
  },()=>{},assert.fail,async ms=>{
    time+=ms;
    if (time===2500 || time===2600) { revision++; pixels++; }
    if (time>4000) throw Error("live scheduler failed to settle");
  },()=>time);
  scheduler.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(inputs,[0,2]);
  assert.equal(captures,3);
  assert.ok(starts[1]>=2850 && starts[1]<=3000);
  assert.equal(scheduler.active,false);
});

test("stopping during live capture prevents submission after an asynchronous host read", async () => {
  const {LiveScheduler} = require("../dist/plugin/live.js");
  let finish;
  const capture=new Promise(resolve=>{finish=resolve;});
  const scheduler=new LiveScheduler(()=>"one",()=>capture,async()=>assert.fail("stale input was sent"),()=>{},assert.fail);
  scheduler.start(); scheduler.stop();
  finish({body:Uint8Array.of(1),location:"doc"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(scheduler.active,false);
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

test("PSD bindings retain scoped controls and reject invalid or ambiguous region references",()=>{
  const {decodeBindings}=require("../dist/plugin/conditioning.js");
  const region={layer:7,prompt:"流水",weight:.25};
  const control={layer:11,region:7,mode:"segmentation",preset:2,custom:true,strength:.75,start:.1,end:.8};
  const make=(regions,controls)=>({version:1,normal:{regions,controls},edit:{regions:[],controls:[]}});
  const valid=make([region],[control]);
  assert.equal(decodeBindings(valid),valid);
  const linked={...make([{...region,layers:[8,11]},{...region,layer:9,layers:[]}],[control]),version:2};
  assert.equal(decodeBindings(linked),linked);
  for(const invalid of [make([region,region],[]),make([],[control]),make([{...region,weight:2}],[]),
    make([region],[{...control,start:-1}]),make([region],[{...control,preset:2.5}]),{...valid,version:3}, {...make([{...region,layers:[7,8]},{...region,layer:9,layers:[8]}],[]),version:2}]){
    assert.throws(()=>decodeBindings(invalid),/区域与控制层/);
  }
});

test("regional thumbnails use the parent offset, preserve alpha and discard stale reads",async()=>{
  let next=0, disposed=0, resume, signal;
  const revoked=[], blobs=new Map(), sizes=[];
  class ImageBlob {
    constructor(raw,meta){this.raw=raw;this.meta=meta;}
  }
  const api={createObjectURL(blob){const id="blob:"+(++next);blobs.set(id,blob);return id;},
    revokeObjectURL(id){revoked.push(id);}};
  const doc={id:1,width:2048,height:1536};
  const host={app:{activeDocument:doc},imaging:{createImageDataFromBuffer(){},putPixels(){},
    async getPixels(opts){
      sizes.push(opts.targetSize);
      const {width,height}=opts.targetSize;
      if(signal){signal();await new Promise(ok=>resume=ok);}
      const raw=new Uint8Array(width*height*4);
      for(let i=0;i<raw.length;i+=4)raw.set([20,100,230,96],i);
      return {imageData:{componentSize:8,components:4,width,height,getData:async()=>raw,dispose(){disposed++;}}};
    }}};
  const exports={};
  runInNewContext(readFileSync("dist/plugin/region-thumbnails.js","utf8"),{exports,ImageBlob,URL:api,require:id=>require("../dist/plugin/"+id)});
  const cache=new exports.RegionThumbnails(host);
  const source={layer:{id:10,bounds:{left:420,top:380,right:440,bottom:400}},
    parent:{bounds:{left:400,top:300,right:600,bottom:500}},image:new Element()};
  cache.update(1,1,[source]);
  await wait(0);
  const first=source.image.src, blob=blobs.get(first);
  assert.deepEqual([blob.meta.width,blob.meta.height],[33,33]);
  assert.deepEqual([sizes[0].width,sizes[0].height],[4,4]);
  assert.deepEqual([...blob.raw.slice((13*33+3)*4,(13*33+3)*4+4)],[20,100,230,96]);
  assert.equal(blob.raw[3],0);
  const other={...source,image:new Element()};
  cache.update(1,1,[other]);await wait(0);
  assert.equal(other.image.src,first);
  assert.equal(sizes.length,1);
  const reading=new Promise(ok=>signal=ok);
  cache.update(1,2,[other]);await reading;
  cache.update(undefined,undefined,[]);resume();await wait(0);
  assert.deepEqual(revoked,[first,"blob:2"]);
  assert.equal(disposed,2);
  assert.equal(other.image.src,first);
});

test("region capture keeps document bindings, layer offsets, alpha and stacking order", async () => {
  const ids = Object.fromEntries(["conditioning","addControl","addRegion","newRegionLayer","regionalPositive","regionAbove","prompts","positive","positiveField","negativeField","showNegative","promptGrip"].map(id=>[id,new Element()]));
  const document = {getElementById: id => ids[id], createElement: () => new Element()};
  const modules = {"./host.js": require("../dist/plugin/host.js"), "./png-host.js": {}, "./region-thumbnails.js":require("../dist/plugin/region-thumbnails.js")}, exports = {};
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
  const ids = Object.fromEntries(["conditioning","addControl","addRegion","newRegionLayer","regionalPositive","regionAbove","prompts","positive","positiveField","negativeField","showNegative","promptGrip"].map(id=>[id,new Element()]));
  const document = {getElementById: id => ids[id], createElement: () => new Element()};
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/conditioning.js","utf8"), {document,exports,require: id => require("../dist/plugin/"+id)});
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
  row().flatMap(item=>item.children).find(item=>item.title === "Generate control layer from current image").handlers.click();
  const [id,mode,bind] = requests[0];
  assert.equal(id,91); assert.equal(mode,"canny");
  doc.layers.unshift({id:8,name:"Canny result"});
  bind(8);
  assert.equal(row()[1].value,"8");
  row().flatMap(item=>item.children).find(item=>item.title === "Generate control layer from current image").handlers.click();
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
  runInNewContext(readFileSync("dist/plugin/png-host.js","utf8"), {exports,require:id=>id==="uxp"?{storage}:require("../dist/plugin/"+id)});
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
