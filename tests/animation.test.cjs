const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function load(name, dependencies, globals = {}) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, "../dist/plugin", name), "utf8");
  vm.runInNewContext(source, {exports, require: key => dependencies[key], ...globals}, {filename:name});
  return exports;
}

function fixture() {
  let current = 2;
  const elements = new Map(), captured = [], writes = [], imports = [], errors = [], trims = [];
  const get = id => {
    if (!elements.has(id)) elements.set(id, {style:{}, handlers:{}, getAttribute() {}, setAttribute() {},
      appendChild() {}, addEventListener(name, fn) { this.handlers[name] = fn; }});
    return elements.get(id);
  };
  get("workspace").value = "animation";
  const selected = {id:7, name:"Source", kind:"pixel"};
  const doc = {id:1, width:256, height:256, path:"C:/art/shot.psd", layers:[selected], activeLayers:[selected],
    saveAs:{psd:async (file, options, copy) => { assert.equal(copy,true); }},
    createLayerGroup:async ({fromLayers}) => { imports.push(Array.from(fromLayers,l=>l.name)); return {id:21}; }};
  const history = [], moves = [];
  let modal = false;
  const host = {app:{documents:[doc],activeDocument:doc},core:{
    executeAsModal:async fn => {
      assert.equal(modal,false);
      modal = true;
      try {return await fn({hostControl:{suspendHistory:async()=>1,resumeHistory:async (_,commit)=>history.push(commit)}});}
      finally {modal = false;}
    }},action:{batchPlay:async commands=>Array.from(commands,c=>{
      if (c._obj==="get") {
        const key=c._target[0]._property;
        return {[key]:({enabled:true,frameRate:24,frameCount:5,currentFrame:current,
          workInTime:{frame:0},workOutTime:{frame:5}})[key]};
      }
      assert.ok(modal);
      if (c._obj==="set") current=c.to.frame;
      if (c._obj==="moveOutTime" && c.timeOffset.seconds===0) trims.push(c.timeOffset.frame);
      return {};
    })}};
  const png = {
    writePng:async (folder,name,bytes)=>{ writes.push(name); return {name}; },
    pngLayerImporter:()=>async file=>({id:50+Number(file.name.match(/\d+/)[0]),
      move:async (target,how)=>moves.push([target.id,how])})
  };
  const rec=load("recording.js",{"./png-host.js":png});
  const {AnimationWorkspace}=load("animation.js",{"./recording.js":rec,"./png-host.js":png},
    {document:{getElementById:get,createElement:()=>get("option")}});
  const options={animated:true,frames:[0,3]};
  const workspace=new AnimationWorkspace(host,async (route,method,data)=>{
    assert.equal(modal,false);
    assert.equal(route,"/animation/keyframes");
    assert.deepEqual(JSON.parse(data).layers,[7]);
    return {json:async()=>options};
  }, (zh,en)=>zh,()=>{},e=>errors.push(e),()=>"data:image/png");
  function refresh(){workspace.refresh(1,"r",async()=>new ArrayBuffer(4));}
  refresh();
  const folder={nativePath:"workspace/test",createFile:async ()=>({delete:async()=>{}})};
  const exchange={...folder,createFolder:async ()=>folder};
  const saved = [], cancelled = [];
  function generate(needsImage=true,full=false) {
    return workspace.generate(async()=>exchange,needsImage,full,42,["replace"],"云",async request=>{
      assert.equal(modal,false);
      const index=current;
      let resolve;
      const download=new Promise(r=>{resolve=r;});
      captured.push({index,request,resolve});
      return {submit:async()=>({download,saved:async()=>saved.push(index),cancel:async()=>cancelled.push(index)})};
    });
  }
  function change(id,value) {
    Object.assign(get(id), value); get(id).handlers.change(); refresh();
  }
  return {captured,generate,change,options,doc,errors,imports,writes,saved,moves,history,trims,
    current:()=>current, seek:value=>{current=value;}, finish:async()=>{
      for (const {resolve} of [...captured].reverse()) resolve(new ArrayBuffer(8));
      await new Promise(setImmediate);
    }};
}

test("完整动画按关键帧取样，同种子，逆序返回仍按时间轴顺序导入一次",async()=>{
  const f=fixture();
  f.change("animationQuality",{value:"quality"});
  await f.generate();
  assert.equal(f.current(),2);
  assert.deepEqual(f.captured.map(x=>[x.index,x.request.seed,x.request.quality,x.request.source.id,
    Array.from(x.request.replace)]),[[0,42,"quality",7,["replace"]],[3,42,"quality",7,[]]]);
  await f.finish();
  assert.deepEqual(f.writes,["frame-3.png","frame-0.png"]);
  assert.deepEqual(f.saved,[3,0]);
  assert.deepEqual(f.imports,[["0","3"]]);
  assert.deepEqual(f.trims,[2,1]);
  assert.deepEqual(f.history,[true]);
  assert.deepEqual(f.errors,[]);
});

test("强度 100% 的编辑任务采集完整播放范围，同时检查源图层是否含有动画",async()=>{
  const f=fixture();
  f.options.animated=false;
  await assert.rejects(f.generate(true,true),/不包含动画/);
  f.options.animated=true;
  await f.generate(true,true);
  assert.deepEqual(f.captured.map(x=>x.index),[0,1,2,3,4]);
  await f.finish();
  assert.deepEqual(f.history,[true]);
  f.doc.path="";
  await assert.rejects(f.generate(false,true),/保存文档/);
});

test("单帧允许未保存文档，写入指定目标；用户移动播放位置后保留文件并停止导入",async()=>{
  for (const [kind,changed] of [["pixel",false],["group",false],["pixel",true]]) {
    const f=fixture();
    f.doc.path=""; f.doc.layers[0].kind=kind;
    f.change("animationSingle",{checked:true});
    await f.generate();
    assert.equal(f.captured[0].request.source,undefined);
    if (changed) f.seek(4);
    await f.finish();
    assert.deepEqual(f.writes,["frame-2.png"]);
    if (changed) {
      assert.deepEqual(f.history,[]);
      assert.match(f.errors[0],/当前时间不匹配.*workspace\/test/);
    } else {
      assert.deepEqual(f.moves,[[7,kind==="group"?"placeInside":"placeBefore"]]);
      assert.deepEqual(f.history,[true]);
    }
  }
});
