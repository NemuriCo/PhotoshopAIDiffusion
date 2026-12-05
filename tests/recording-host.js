// The host runner prepends the recording module from the CCX and a unique project-local fixture path.
const ps = require("photoshop");
const storage = require("uxp").storage.localFileSystem;
const result = {host:require("uxp").host.version, archive:config.archive, passed:false, samples:[]};
let folder, doc;
try {
  folder = await storage.getEntryWithUrl(config.url);
  doc = await ps.app.createDocument({width:8,height:8,resolution:72,fill:"white",name:"录制时间轴测试"});
  const file = await folder.createFile("canvas.psd",{overwrite:false});
  await doc.saveAs.psd(file);
  const before = doc.activeHistoryState;
  const take = {document:doc.id,path:doc.path,width:8,height:8,exchange:folder,prompt:"测试",frames:config.frames};
  await recording.importRecording(ps,take);
  result.layers = Array.from(doc.layers,layer=>({name:layer.name,kind:layer.kind,
    children:layer.kind==="group"?Array.from(layer.layers,x=>x.name):[]}));
  const group = doc.layers.find(layer=>layer.name==="[Rec] 0-2: 测试");
  if (!group || group.layers.length!==2) throw Error("Missing imported frame group");
  const groupHistory = doc.activeHistoryState;
  result.group = group.name;
  const [timeline] = await ps.action.batchPlay([{_obj:"get",_target:[{_property:"frameRate"},{_ref:"timeline"}]}],{});
  result.fps=timeline.frameRate;
  const sample = position=>{
    const point=doc.colorSamplers.add(position);
    try { const {red,green,blue}=point.color.rgb; return [red,green,blue].map(Math.round); }
    finally { point.remove(); }
  };
  for (let frame=0;frame<2;frame++) {
    const [reply]=await ps.action.batchPlay([{_obj:"set",_target:[{_property:"time"},{_ref:"timeline"}],
      to:{_obj:"timecode",seconds:0,frame,frameRate:result.fps}}],{});
    if (reply._obj==="error") throw Error(reply.message);
    result.samples.push({center:sample({x:4,y:4}),border:sample({x:0,y:0})});
  }
  const expected=[{center:[255,0,0],border:[255,255,255]},{center:[0,0,255],border:[255,255,255]}];
  if (JSON.stringify(result.samples)!==JSON.stringify(expected)) throw Error("Unexpected timeline pixels");
  result.history={before:before.id,after:groupHistory.id,name:groupHistory.name};
  if (before.id===groupHistory.id || groupHistory.name!==group.name)
    throw Error("Missing recording history entry");
  const state=await recording.timeline(ps);
  if (state.current!==1 || state.fps!==result.fps) throw Error("Timeline cursor mismatch: "+JSON.stringify(state));
  const framesDir=await folder.getEntry(config.frames[0].folder);
  const frames=[];
  for (const [i,entry] of config.frames.entries())
    frames.push({file:await framesDir.getEntry(entry.file),index:i*3,duration:i===0?3:2});
  const generated=await recording.importTimelineFrames(ps,take,"动画曝光测试",frames,undefined,state.fps);
  const animationGroup=doc.layers.find(l=>l.id===generated);
  if (!animationGroup || animationGroup.layers.length!==2) throw Error("Missing animation exposures");
  result.exposures=[];
  for (const frame of [0,1,2,3,4]) {
    await ps.action.batchPlay([{_obj:"set",_target:[{_property:"time"},{_ref:"timeline"}],
      to:{_obj:"timecode",seconds:0,frame,frameRate:state.fps}}],{});
    result.exposures.push(sample({x:4,y:4}));
  }
  if (result.exposures.map(c=>c.join()).join("|")!==["255,0,0","255,0,0","255,0,0","0,0,255","0,0,255"].join("|"))
    throw Error("Animation exposure duration mismatch");
  await recording.importTimelineFrames(ps,take,"单帧测试",[{file:frames[0].file,index:4,duration:1}],
    {target:animationGroup,frame:4},state.fps);
  if (!animationGroup.layers.find(l=>l.name==="单帧测试") || sample({x:4,y:4}).join()!=="255,0,0")
    throw Error("Single frame was not inserted at time 4");
  result.singleFrame=true;
  doc.activeHistoryState=before;
  if (doc.layers.length!==1 || doc.layers[0].kind==="group") throw Error("Undo did not restore the source layers");
  result.undo=true;
  const frameFile=await (await folder.getEntry(config.frames[0].folder)).getEntry(config.frames[0].file);
  const bytes=await frameFile.read({format:require("uxp").storage.formats.binary});
  const target={id:doc.id,docWidth:8,docHeight:8};
  const layerId=await modules["png-host.js"].applyPng(ps,target,bytes,"录制帧回写",folder);
  const layer=doc.layers.find(l=>l.id===layerId);
  result.png={name:layer.name,center:sample({x:4,y:4}),border:sample({x:0,y:0})};
  if (result.png.name!=="录制帧回写" || result.png.center.join()!=="255,0,0" || result.png.border.join()!=="255,255,255")
    throw Error("PNG new-layer pixel mismatch");
  if(modules["graph-host.js"]){
    const read=async index=>(await framesDir.getEntry(config.frames[index].file)).read({format:require("uxp").storage.formats.binary});
    const output={images:[[8,8],[8,8]],offset:[2,2],name:"工作流输出",batch_mode:"layers",resize_canvas:false,text:{}};
    const base=doc.activeHistoryState, count=doc.layers.length;
    await modules["graph-host.js"].applyGraph(ps,target,output,0,"regular",folder,read);
    result.graphLayers=Array.from(doc.layers).slice(0,2).map(l=>l.name);
    if(doc.layers.length!==count+2 || result.graphLayers.join()!=="[Layer 2] 工作流输出,[Layer 1] 工作流输出" ||
       sample({x:4,y:4}).join()!=="0,0,255" || sample({x:0,y:0}).join()!=="255,255,255")
      throw Error("工作流多图层输出与样例不一致");
    doc.activeHistoryState=base;
    if(doc.layers.length!==count)throw Error("工作流图层未一次性撤销");
    await doc.resizeCanvas(6,6,ps.constants.AnchorPosition.TOPLEFT);
    const smaller=doc.activeHistoryState;
    await modules["graph-host.js"].applyGraph(ps,{...target,docWidth:6,docHeight:6},
      {...output,images:[[8,8]],resize_canvas:true},0,"regular",folder,read);
    result.graphResize=[doc.width,doc.height];
    if(result.graphResize.join()!=="8,8" || doc.activeLayers[0].name!=="[Generated] 工作流输出" ||
       sample({x:4,y:4}).join()!=="255,0,0")throw Error("工作流画布尺寸或图层错误");
    doc.activeHistoryState=smaller;
    if(doc.width!==6 || doc.height!==6 || doc.layers.length!==count)throw Error("画布未随图层一起撤销");
    result.graphUndo=true;
  }
  const selectionDoc=await ps.app.open(await folder.getEntry("selection-source.png"));
  try {
    const [selection]=await ps.action.batchPlay([{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],
      to:{_ref:"channel",_enum:"channel",_value:"transparencyEnum"}}],{});
    if(selection._obj==="error")throw Error(selection.message);
    const host=modules["host.js"];
    const f=await host.capture(ps,true,true);
    const source=[[0,64,128,64,0],[64,255,255,192,64],[128,255,0,128,0],[64,255,128,0,0],[0,64,0,0,0]];
    const full=new Uint8Array(18*14);
    if(!f.mask)throw Error("宿主没有读取选区蒙版");
    for(let y=0;y<f.height;y++)full.set(f.mask.subarray(y*f.width,(y+1)*f.width),(y+f.area.top)*18+f.area.left);
    for(let y=0;y<14;y++)for(let x=0;x<18;x++){
      if(full[y*18+x] !== (source[y-3]?.[x-6] ?? 0))throw Error("选区像素偏差 "+[x,y,full[y*18+x]]);
    }
    const count=selectionDoc.layers.length;
    const rgba=new Uint8Array(f.width*f.height*4).fill(255);
    const layerID=await host.apply(ps,f,rgba,"不规则选区回写");
    const raw=await host.imagingAPI(ps).getPixels({documentID:f.id,layerID,sourceBounds:f.area,colorSpace:"RGB",
      colorProfile:"sRGB IEC61966-2.1",componentSize:8,applyAlpha:false});
    const pixels=await host.unpackPixels(raw,f.area,false);
    if(pixels.components!==4 || f.mask.some((v,i)=>pixels.pixels[i*4+3]!==v))throw Error("回写图层的 Alpha 与羽化选区不符");
    if(selectionDoc.layers.length!==count+1)throw Error("回写未新建独立图层");
    result.selection={document:[18,14],bounds:f.area,coverage:[...new Set(full)].sort((a,b)=>a-b),
      checkedPixels:full.length,layerAlpha:true};
  } finally {await selectionDoc.closeWithoutSaving();}
  result.passed=true;
} catch (error) { result.error=String(error); result.stack=String(error.stack || ""); }
finally {
  try { if (doc) await doc.closeWithoutSaving(); }
  catch (error) { result.passed=false; result.error=String(error); }
  if (folder) await (await folder.createFile("result.json",{overwrite:false})).write(JSON.stringify(result));
  else require("fs").writeFileSync(config.path,JSON.stringify(result),"utf-8");
}
