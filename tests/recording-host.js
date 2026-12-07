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
  if (modules["animation.js"]) {
    const fields=document.createElement("div");
    fields.innerHTML='<input id="workspace" value="animation"><input id="animationBatch" type="radio"><input id="animationSingle" type="radio">'
      +'<label id="batchModeLabel"><span id="batchCaption"></span></label><label id="frameModeLabel"><span id="singleCaption"></span></label>'
      +'<select id="animationQuality"><option id="fastOption" value="fast"></option><option id="qualityOption" value="quality"></option></select>'
      +'<button id="generate"></button><span id="generateLabel"></span><select id="animationTarget"></select><div id="animationDisplay"><img id="animationImage"></div>';
    document.body.appendChild(fields);
    try {
      const errors=[], find=id=>document.getElementById(id);
      const {AnimationWorkspace}=modules["animation.js"];
      let uploaded=false, plan;
      const workspace=new AnimationWorkspace(ps,async(route,method,body)=>{
        if(route!=="/animation/keyframes" || method!=="POST" || typeof body==="string" || uploaded)
          throw Error("时间轴快照没有通过二进制请求提交");
        uploaded=true;
        const request=await folder.createFile("animation-request.bin",{overwrite:false});
        await request.write(body,{format:require("uxp").storage.formats.binary});
        await (await folder.createFile("animation-request.ready",{overwrite:false})).write("1");
        for(let i=0;i<120 && !plan;i++){
          const response=(await folder.getEntries()).find(entry=>entry.name==="animation-plan.json");
          if(response)plan=JSON.parse(await response.read());
          else await new Promise(resolve=>setTimeout(resolve,100));
        }
        if(!plan)throw Error("未收到实际 Photoshop 快照的关键帧解析结果");
        return {json:async()=>plan};
      },zh=>zh,()=>{},error=>errors.push(error),()=>"");
      workspace.refresh(doc.id,"directory",async()=>null);
      find("frameModeLabel").dispatchEvent(new Event("click"));
      workspace.refresh(doc.id,"directory",async()=>null);
      find("animationTarget").value=String(animationGroup.id);
      find("animationTarget").dispatchEvent(new Event("change"));
      const png=await frames[1].file.read({format:require("uxp").storage.formats.binary});
      const output=modules["png-host.js"].chooseAnimationFolder;
      const transport={limit:128*1024**2,shared:async()=>{throw Error("验收不应再次请求项目交换目录");}};
      const collect=async()=>({submit:async()=>({download:Promise.resolve(png),saved:async()=>{},cancel:async()=>{}})});
      await workspace.generate(output,false,true,42,[],"输出目录测试",collect,transport);
      const imported=()=>animationGroup.layers.some(layer=>layer.name.endsWith("输出目录测试"));
      for(let i=0;i<70 && !imported() && !errors.length;i++)await new Promise(resolve=>setTimeout(resolve,100));
      if(!imported() || uploaded || sample({x:4,y:4}).join()!=="0,0,255")throw Error("从自选目录导入动画单帧失败："+errors.join("\n"));
      result.animationOutput={separateFolder:true,onTimeline:true};

      const [selected]=await ps.action.batchPlay([{_obj:"select",_target:[{_ref:"layer",_id:animationGroup.id}],makeVisible:false}],{});
      if(selected._obj==="error")throw Error(selected.message);
      find("batchModeLabel").dispatchEvent(new Event("click"));
      workspace.refresh(doc.id,"batch",async()=>null);
      const captures=[];
      await workspace.generate(output,true,false,42,[],"自选目录关键帧",async(request,directory)=>{
        if(request.source?.id!==animationGroup.id || !directory.nativePath.startsWith(folder.nativePath))
          throw Error("完整动画的源图层或帧输出目录不符");
        captures.push((await recording.timeline(ps)).current);
        return collect();
      },transport);
      const batch=()=>doc.layers.find(layer=>layer.kind==="group" && layer.name.endsWith("自选目录关键帧"));
      for(let i=0;i<100 && !batch() && !errors.length;i++)await new Promise(resolve=>setTimeout(resolve,100));
      if(!uploaded || !batch() || batch().layers.length!==plan.frames.length || captures.join()!==plan.frames.join())
        throw Error("完整动画未从自选目录读取关键帧并写回时间轴："+errors.join("\n"));
      result.animationOutput.keyframes=captures;
      if((await folder.getEntries()).some(entry=>/^timeline-.*\.psd$/.test(entry.name)))throw Error("时间轴临时快照没有清理");
      const gif = await ps.app.open(await folder.getEntry("animation-source.gif"));
      let generatedGif;
      try {
        const beforeGif = await recording.frameAnimation(ps);
        if(beforeGif?.count!==config.gif.colors.length || beforeGif.loopCount!==config.gif.plays)
          throw Error("Photoshop 未打开完整的 GIF 帧动画 · "+JSON.stringify(beforeGif));
        await recording.seekFrameAnimation(ps,gif.id,beforeGif.current,4);
        const gifErrors=[], submissions=[];
        let gifImported=false;
        const gifWorkspace=new AnimationWorkspace(ps,async()=>{throw Error("GIF 无需 PSD 快照");},
          zh=>zh,()=>{gifImported=true;},error=>gifErrors.push(error),()=>"");
        gifWorkspace.refresh(gif.id,"gif",async()=>null);
        const sampleGif=async()=>{
          const {frame}=await modules["host.js"].frameBounds(ps,true);
          const data=await modules["host.js"].capture(ps,true,false,async()=>frame.area,true);
          return Array.from(data.pixels.slice(0,3));
        };
        await gifWorkspace.generate(output,true,false,42,[],"GIF 帧动画测试",async request=>{
          const {current}=await recording.frameAnimation(ps);
          if(request.source || current!==submissions.length || (await sampleGif()).join()!==config.gif.colors[current].join())
            throw Error("GIF 源帧顺序或合成像素不符 · "+current);
          let resolve;
          const download=new Promise(ok=>{resolve=ok;});
          submissions.push(resolve);
          return {submit:async()=>({download,saved:async()=>{},cancel:async()=>{}})};
        },transport);
        if(submissions.length!==config.gif.colors.length || (await recording.frameAnimation(ps)).current!==4)
          throw Error("没有处理全部 GIF 帧或没有恢复源文档播放位置");
        for(let i=submissions.length-1;i>=0;i--)
          submissions[i](await (await folder.getEntry("expected-"+i+".png")).read({format:require("uxp").storage.formats.binary}));
        for(let i=0;i<200 && !gifErrors.length;i++){
          const active=ps.app.activeDocument;
          if(gifImported && active.id!==gif.id && active.name==="生成的帧动画" &&
              (await recording.frameAnimation(ps))?.count===submissions.length){
            generatedGif=active;break;
          }
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        if(gifErrors.length || !generatedGif)throw Error("生成的 GIF 时间轴导入失败 · "+gifErrors.join("\n"));
        const outcome=await recording.frameAnimation(ps), delays=[];
        if(outcome.loopCount!==beforeGif.loopCount || outcome.current!==0)
          throw Error("生成的 GIF 循环或起始帧不符 · "+JSON.stringify(outcome));
        for(let i=0;i<outcome.count;i++){
          await recording.seekFrameAnimation(ps,generatedGif.id,Math.max(0,i-1),i);
          delays.push(Math.round(await recording.frameDelay(ps)*1000));
          if((await sampleGif()).join()!==config.gif.result[i].join())
            throw Error("生成帧顺序或图层可见性不符 · "+i);
        }
        if(delays.join()!==config.gif.durations.join())throw Error("GIF 每帧时长不符 · "+delays.join());
        result.gif={frames:outcome.count,loop:outcome.loopCount,delaysMs:delays,sourceFrameRestored:true,verifiedPixels:true};
      } finally {
        if(generatedGif)await generatedGif.closeWithoutSaving();
        await gif.closeWithoutSaving();
      }
    } finally { fields.remove(); }
  }
  doc.activeHistoryState=before;
  if (doc.layers.length!==1 || doc.layers[0].kind==="group") throw Error("Undo did not restore the source layers");
  result.undo=true;
  const frameFile=await (await folder.getEntry(config.frames[0].folder)).getEntry(config.frames[0].file);
  const bytes=await frameFile.read({format:require("uxp").storage.formats.binary});
  const {frame:target}=await modules["host.js"].frameBounds(ps,true);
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
