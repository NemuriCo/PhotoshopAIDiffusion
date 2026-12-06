// A PSJS has a separate permission grant. The project runner forwards these requests to the real Bridge.
const ps=require("photoshop"),fs=require("fs"),uxp=require("uxp"),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const dir=config.dir,entry=id=>document.getElementById(id);
let serial=0,attempts=0,source,output,dialog,css,ioFolder,opened,prepared=false,plan,lastError="";
const layerRegion=["generate-region","refine-layer-region"].includes(config.mode);
const graphLive=config.mode==="graph-live",graphAnimation=config.mode==="graph-animation";
const graphJob=config.mode==="graph" || graphLive || graphAnimation;
const report={passed:false,host:uxp.host.version,mode:config.mode,archive:config.archive};
async function forward(url,options={}){
  const method=options.method || "GET",path=url.slice("http://127.0.0.1:7823".length),key=dir+"/"+String(++serial);
  if(method==="POST" && path==="/jobs" && ++attempts>1)throw Error("本次验收只允许单张任务");
  if(options.body){
    const file=await ioFolder.createFile(serial+".body",{overwrite:false});
    if(typeof options.body==="string")await file.write(options.body);
    else await file.write(options.body,{format:uxp.storage.formats.binary});
  }
  const number=key.slice(key.lastIndexOf("/")+1);
  const reviewControl=config.mode==="regions" && method==="POST" && path==="/jobs";
  fs.writeFileSync(key+".request",JSON.stringify({path:reviewControl?"/test/control-workflow":path,method}),"utf8");
  for(let i=0;i<1200;i++){
    const files=await ioFolder.getEntries();
    if(files.some(f=>f.name===number+".reply")){
      const {status}=JSON.parse(fs.readFileSync(key+".reply","utf8"));
      if(status>=400){
        const message=fs.readFileSync(key+".data","utf8");
        if((config.prepareOnly || reviewControl) && status===409 && path==="/jobs" && message==="已完成提交前校验")prepared=true;
        else lastError=message;
      }
      if(method==="GET" && /^\/jobs\/[a-f0-9-]+$/.test(path) && status===200){
        const job=JSON.parse(fs.readFileSync(key+".data","utf8"));
        if(job.state==="error" || job.state==="cancelled")lastError=job.error || job.state;
      }
      if(path==="/context" && status===200)plan=JSON.parse(fs.readFileSync(key+".data","utf8"));
      return {ok:status>=200 && status<300,status,text:async()=>fs.readFileSync(key+".data","utf8"),
        json:async()=>JSON.parse(fs.readFileSync(key+".data","utf8")),arrayBuffer:async()=>(await ioFolder.getEntry(number+".data")).read({format:uxp.storage.formats.binary})};
    }
    await sleep(100);
  }
  throw Error("本地 Bridge 请求超时 "+path);
}
function bundled(name){
  if(name==="photoshop" && config.pngHistory) return {app:ps.app,action:ps.action,core:ps.core,constants:ps.constants};
  if(name==="uxp" && (graphJob || config.pngHistory)){
    // PSJS supplies the project folder that an installed panel obtains from the user's picker.
    const storage=Object.create(uxp.storage), local=Object.create(uxp.storage.localFileSystem);
    Object.defineProperty(local,"getFolder",{value:()=>uxp.storage.localFileSystem.getEntryWithUrl(config.exchange)});
    Object.defineProperty(storage,"localFileSystem",{value:local});
    return Object.create(uxp,{storage:{value:storage}});
  }
  if(!name.startsWith("./"))return require(name);
  const key=name.slice(2);
  if(!(key in modules)){modules[key]={};factories[key](modules[key],bundled,forward);}
  return modules[key];
}
async function waitFor(predicate,seconds,label){
  for(let i=0;i<seconds*5;i++){if(lastError)throw Error(lastError);if(predicate())return;await sleep(200);}
  throw Error(label+"："+entry("status").textContent);
}
function click(button){if(!button || button.disabled)throw Error("控件不可点击");button.dispatchEvent(new Event("click",{bubbles:true}));}
async function saveMaskedLayers(doc,folder){
  const result=doc.activeLayers[0];
  result.visible=false;
  await doc.saveAs.png(await folder.createFile("original.png",{overwrite:false}),{},true);
  result.visible=true;
  for(const other of doc.layers)if(other.id!==result.id)other.visible=false;
  await doc.saveAs.png(await folder.createFile("layer.png",{overwrite:false}),{},true);
}
async function applyArchivedPng(folder,frame){
  const {applyPng}=bundled("./png-host.js");
  const sample=await (await folder.getEntry("sample.png")).read({format:uxp.storage.formats.binary});
  const layers=source.layers.length;
  let error="";
  try{await applyPng(ps,{...frame,area:{...frame.area,right:frame.area.right-1}},sample,"无效的样本尺寸",folder);}
  catch(e){error=String(e?.message || e);}
  if(!error.includes("尺寸不一致") || source.layers.length!==layers)throw Error("尺寸错误未回滚："+error);
  const state=source.activeHistoryState;
  const testLayer=await applyPng(ps,frame,sample,"局部 PNG 撤销验收",folder);
  const index=Array.from(source.historyStates,s=>s.id).indexOf(state.id);
  if(index<0 || source.historyStates.length!==index+2 || source.activeLayers[0].id!==testLayer)throw Error("PNG 回写没有合并为一次历史操作");
  source.activeHistoryState=state;
  if(source.layers.length!==layers)throw Error("无法单步撤销回写");
  const {HistoryDocuments,encodeImage}=bundled("./history-document.js");
  const encoded=encodeImage(sample),name="局部 PNG 样本",id="png-history-sample";
  const record={id,frame,name,title:name,state:"done",settings:"",timestamp:Date.now(),seed:42,
    thumbWidth:frame.width,thumbHeight:frame.height,preview:"data:image/png;base64,"+encoded};
  await new HistoryDocuments(ps).add([record],{"0":encoded},20*1024**2);
  const psd=await folder.createFile("PNG 历史.psd",{overwrite:false});
  await source.saveAs.psd(psd);
  const previous=source.id;
  await source.closeWithoutSaving();
  source=await ps.app.open(psd);
  document.dispatchEvent(new Event("pointerenter"));
  await waitFor(()=>entry("history").querySelectorAll(".historyThumb").length===1,8,"未恢复样本历史");
  click(entry("history").querySelector(".historyThumb").children[0]);
  click(entry("history").querySelector(".historySelected").querySelector(".historyApply").children[0]);
  await waitFor(()=>source.layers.length===layers+1 && entry("status").textContent.includes("已写入"),12,"PNG 历史应用失败");
  const saved=await new HistoryDocuments(ps).read(source.id);
  if(source.id===previous || !saved[0]?.used)throw Error("重开文档的历史条目未标记为已应用");
  const layer=source.activeLayers[0],b=layer.bounds;
  report.pngHistory={used:true,reopened:true,undoSteps:1,invalidDimensionsRolledBack:true,
    bounds:[b.left,b.top,b.right,b.bottom],layer:layer.name};
  return layer.id;
}

async function verifyGeneration(folder){
  const masked=["fill","expand","refine-region"].includes(config.mode);
  const initialLayers=source.layers.length;
  click(entry("generate"));
  if(config.pngHistory){
    report.pngInput={profile:source.colorProfileName,depth:source.bitsPerChannel};
    await waitFor(()=>attempts>0,12,"面板未提交区域 PNG");
  }
  await waitFor(()=>prepared || (graphLive ? !entry("graphApplyLive").disabled && entry("preview").style.display==="block"
    : entry("history").querySelector(".historySelected")),240,"未收到生成图像");
  if(prepared){
    report.prepared=true;
    if(masked || layerRegion){
      const host=bundled("./host.js");
      const frame=await host.capture(ps,true,false,async()=>plan,false,layerRegion?async()=>plan:undefined);
      let id;
      if(config.pngHistory)id=await applyArchivedPng(folder,frame);
      else {
        const file=await folder.getEntry("sample.rgba");
        const rgba=new Uint8Array(await file.read({format:uxp.storage.formats.binary}));
        id=await host.apply(ps,frame,rgba,"选区回写验收");
      }
      if(source.layers.length!==initialLayers+1 || source.activeLayers[0].id!==id)throw Error("回写未创建独立图层");
      if(config.canvas){
        const bounds=source.activeLayers[0].bounds;
        if(bounds.left<plan.left || bounds.top<plan.top || bounds.right>plan.right || bounds.bottom>plan.bottom ||
            bounds.right<=bounds.left || bounds.bottom<=bounds.top)throw Error("结果层超出右下角预期范围");
        report.resultBounds=[bounds.left,bounds.top,bounds.right,bounds.bottom];
        // Export the original 512 px fixture only after validating absolute layer coordinates.
        await source.crop({left:source.width-512,top:source.height-512,right:source.width,bottom:source.height});
      }
      await source.saveAs.png(await folder.createFile("photoshop.png",{overwrite:false}),{},true);
      await saveMaskedLayers(source,folder);
      report.sampleLayer=id;
    }
  }else{
    const selected=entry("history").querySelector(".historySelected");
    if(!graphLive && !selected)throw Error(entry("status").textContent);
    const before=new Set(Array.from(ps.app.documents,d=>d.id));
    if(ps.app.activeDocument.id!==source.id)throw Error("活动文档已切换");
    if(graphLive){
      click(entry("generate"));
      await waitFor(()=>entry("generateIcon").getAttribute("src").includes("play"),10,"实时生成未停止");
      report.stopped=true;
      click(entry("graphApplyLive"));
    }else click(selected.querySelector(".historyApply").children[0]);
    const frameGroup=()=>Array.from(source.layers).find(l=>l.kind==="group" && l.name==="[Animation] "+config.graphId && l.layers.length===2);
    await waitFor(()=>config.mode==="upscale"?ps.app.activeDocument.id!==source.id:
      graphAnimation?!!frameGroup():source.layers.length>initialLayers,45,"未写入 Photoshop");
    if(config.mode==="upscale"){
      const active=ps.app.activeDocument;
      if(before.has(active.id) || active.name!=="Upscale 4×" || active.width!==512 || active.height!==512)
        throw Error("活动文档与预期的放大结果不符");
      output=active;
    }else output=source;
    await output.saveAs.png(await folder.createFile("photoshop.png",{overwrite:false}),{},true);
    if(graphAnimation){
      const group=frameGroup();
      output.activeLayers=[group];
      report.frames=Array.from(group.layers,l=>l.name);
      if(report.frames.slice().sort().join()!=="0,1")throw Error("工作流时间轴的两帧未按顺序命名");
      const {timeline}=bundled("./recording.js");
      const state=await timeline(ps);
      report.fps=state.fps;
      if(!state.fps || state.current!==0)throw Error("未在视频时间轴的第 0 帧");
      await saveMaskedLayers(output,folder);
      const [at]=await ps.action.batchPlay([{_obj:"set",_target:[{_property:"time"},{_ref:"timeline"}],
        to:{_obj:"timecode",seconds:0,frame:1,frameRate:state.fps}}],{});
      if(at._obj==="error" || (await timeline(ps)).current!==1)throw Error("不能读取时间轴第 1 帧");
      await output.saveAs.png(await folder.createFile("frame-1.png",{overwrite:false}),{},true);
    }else if(masked || graphJob || layerRegion)await saveMaskedLayers(output,folder);
    report.result={width:output.width,height:output.height,layer:output.activeLayers[0].name,thumbnails:entry("history").querySelectorAll(".historyThumb").length};
    report.passed=true;
  }
}
try{
  const folder=ioFolder=await uxp.storage.localFileSystem.getEntryWithUrl(config.folder);
  source=await ps.app.open(await folder.getEntry("input.png"));
  if(config.pngHistory){
    const input=source;
    source=await ps.app.createDocument({name:"PNG 区域验收",width:input.width,height:input.height,
      mode:ps.constants.NewDocumentMode.RGB,depth:8,profile:"sRGB IEC61966-2.1",fill:ps.constants.DocumentFill.TRANSPARENT});
    const empty=source.activeLayers[0];
    try{await input.duplicateLayers([input.layers[0]],source);}finally{await input.closeWithoutSaving();}
    await empty.delete();
  }
  const masked=["fill","expand","refine-region"].includes(config.mode);
  if(masked){
    const selectionDoc=await ps.app.open(await folder.getEntry("selection.png"));
    try{await selectionDoc.duplicateLayers([selectionDoc.layers[0]],source);}
    finally{await selectionDoc.closeWithoutSaving();}
    const maskLayer=source.layers[0];
    source.activeLayers=[maskLayer];
    const [set]=await ps.action.batchPlay([{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],
      to:{_ref:"channel",_enum:"channel",_value:"transparencyEnum"}}],{});
    if(set._obj==="error")throw Error(set.message);
    maskLayer.visible=false;
    source.activeLayers=[source.layers[1]];
  }
  if(graphJob){
    const {GraphDocuments}=bundled("./graph-document.js");
    await new GraphDocuments(ps).write(source.id,{version:1,selected:{id:config.graphId,source:"document"},
      graph:config.graph,params:{},mode:graphLive?"live":graphAnimation?"animation":"regular",height:139});
  }
  css=document.createElement("style");css.textContent=config.css;document.body.appendChild(css);
  dialog=document.createElement("dialog");dialog.innerHTML=config.html;document.body.appendChild(dialog);
  opened=dialog.uxpShowModal({title:"真实显卡验收",size:{width:422,height:430}});
  bundled("./entry.js");
  await waitFor(()=>!entry("generate").disabled && entry("style").getAttribute("data-selected-style"),45,"面板未就绪");
  if(config.mode==="graph"){
    click(entry("settingsToggle"));
    click(entry("connect"));
    await waitFor(()=>!entry("connect").disabled && entry("connection").textContent.includes("已连接 · http://127.0.0.1:8188"),15,"连接按钮没有显示本机服务的确认信息");
    report.manualConnect=entry("connection").textContent;
    click(entry("settingsToggle"));
  }
  // Photoshop can refuse document metadata writes while this test dialog is open.
  dialog.close();await opened;opened=undefined;
  if(graphJob){
    click(entry("workspace"));click(entry("chooseGraph"));
    await waitFor(()=>!entry("generate").disabled && entry("workflow").children.length>0,30,"内嵌工作流未加载");
  }else if(config.mode==="upscale"){
    entry("upscaler").value=config.model;
    entry("factor").value="4";
    entry("refineUpscale").checked=false;
    click(entry("workspace"));click(entry("chooseUpscale"));
  }else{
    click(entry("style"));click(entry("styleMenu").querySelector('[data-style-id="'+config.style+'"]'));
    if(config.mode==="refine-region" || config.mode==="refine-layer-region"){
      entry("strengthNumber").value="55";
      entry("strengthNumber").dispatchEvent(new Event("change",{bubbles:true}));
    }
    entry("positive").value=config.mode==="expand"?"wooden table, sunlit window, soft natural light":config.mode==="fill"?"golden floral pattern on a blue porcelain teacup":"A blue ceramic teacup on a wooden table, soft window light, still life photograph";
  }
  if(layerRegion){
    const text=(id,value)=>{entry(id).value=value;entry(id).dispatchEvent(new Event("input",{bubbles:true}));};
    text("positive","雨后的河岸");
    click(entry("addRegion"));text("regionalPositive","外部区域");
    const input=await ps.app.open(await folder.getEntry("selection.png"));
    try{await input.duplicateLayers([input.layers[0]],source);}finally{await input.closeWithoutSaving();}
    source.activeLayers=[source.layers[0]];
    document.dispatchEvent(new Event("pointerenter"));await sleep(450);
    click(entry("addRegion"));text("regionalPositive","石拱桥");
    await waitFor(()=>!entry("regionMask").disabled,4,"区域生成按钮未启用");
    click(entry("regionMask"));
    const action=(config.mode==="generate-region"?"生成":"优化")+" 区域";
    await waitFor(()=>entry("generateLabel").textContent===action,4,"区域操作文字不符 "+entry("generateLabel").textContent+" / "+entry("regionMask").getAttribute("aria-pressed"));
    await source.saveAs.png(await folder.createFile("before.png",{overwrite:false}),{},true);
    report.regionAction={text:action,styleBeforeSave:entry("style").getAttribute("data-selected-style"),layer:source.activeLayers[0].id,selected:entry("regionMask").getAttribute("aria-pressed")};
  }
  if(layerRegion){
    const state=()=>ps.action.batchPlay([{_obj:"get",_target:[{_property:"generatorSettings"},{_ref:"document",_id:source.id}]}],{});
    for(let i=0;i<30;i++){
      const [current]=await state();
      const settings=current.generatorSettings?.photoshopAIDiffusionGeneration?.json;
      if(settings && JSON.parse(settings).state.regionOnly)break;
      await sleep(100);
    }
    const [stored]=await state();
    const saved=stored.generatorSettings?.photoshopAIDiffusionGeneration?.json;
    if(!saved || !JSON.parse(saved).state.regionOnly)throw Error("开关未写入文档："+entry("status").textContent);
    report.regionAction.savedSettings=JSON.parse(saved).state;
    const psd=await folder.createFile("当前区域.psd",{overwrite:false});
    await source.saveAs.psd(psd);
    await source.closeWithoutSaving();
    document.dispatchEvent(new Event("pointerenter"));await sleep(250);
    source=await ps.app.open(psd);
    document.dispatchEvent(new Event("pointerenter"));
    await waitFor(()=>entry("regionMask").getAttribute("aria-pressed")==="true" && entry("regionalPositive").value==="石拱桥",8,"重开 PSD 后区域开关或提示词丢失");
    await waitFor(()=>entry("style").getAttribute("data-selected-style")===config.style &&
      Number(entry("strengthNumber").value)===(config.mode==="generate-region"?100:55),8,"未恢复 PSD 的风格与强度");
    const restoredStyle=entry("style").getAttribute("data-selected-style"),restoredStrength=Number(entry("strengthNumber").value);
    if(restoredStyle!==config.style || restoredStrength!==(config.mode==="generate-region"?100:55))
      throw Error("重开后采样设置不符："+restoredStyle+" / "+restoredStrength);
    report.regionAction.reopened=true;report.regionAction.style=restoredStyle;report.regionAction.strength=restoredStrength;
    const [selection]=await ps.action.batchPlay([{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],
      to:{_obj:"rectangle",left:{_unit:"pixelsUnit",_value:32},top:{_unit:"pixelsUnit",_value:48},
          right:{_unit:"pixelsUnit",_value:96},bottom:{_unit:"pixelsUnit",_value:80}}}],{});
    if(selection._obj==="error")throw Error(selection.message);
    const selected=await bundled("./host.js").capture(ps,false,false,undefined,false,async()=>{throw Error("已选区错误地执行区域裁切");});
    if(selected.mask?.length!==64*32 || selected.area.left!==32 || selected.area.top!==48)throw Error("未优先读取画布选区");
    report.regionAction.explicitSelection=[selected.area.left,selected.area.top,selected.width,selected.height];
    const [cleared]=await ps.action.batchPlay([{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],to:{_enum:"ordinal",_value:"none"}}],{});
    if(cleared._obj==="error")throw Error(cleared.message);
    document.dispatchEvent(new Event("pointerenter"));await sleep(250);
  }
  if(config.canvas){
    await source.resizeCanvas(config.canvas[0],config.canvas[1],ps.constants.AnchorPosition.BOTTOMRIGHT);
    if(source.width!==config.canvas[0] || source.height!==config.canvas[1])throw Error("测试画布尺寸不符");
    document.dispatchEvent(new Event("pointerenter"));await sleep(400);
    await waitFor(()=>!entry("generate").disabled && entry("generateLabel").textContent===report.regionAction.text,8,"大画布区域未就绪");
    let message="";
    try{await bundled("./host.js").capture(ps,false,false,undefined,true);}catch(error){message=error.message;}
    if(!message.includes("8 Mi"))throw Error("整图像素预算未生效");
    report.wholeCanvasGuard=message;
  }
  report.source={id:source.id,width:source.width,height:source.height};
  if(config.mode==="regions")await reviewRegions(folder);
  else await verifyGeneration(folder);
}catch(e){report.error=String(e);report.stack=String(e.stack || "");}
finally{
  try{if(dialog){if(opened){dialog.close();await opened;}dialog.remove();}if(css)css.remove();
    if(output && output.id!==source?.id)await output.closeWithoutSaving();if(source)await source.closeWithoutSaving();
  }catch(e){report.error=String(e);report.passed=false;}
  fs.writeFileSync(dir+"/host.json",JSON.stringify(report),"utf8");
}
