// Run the packaged entry point in a Photoshop UXP script dialog using a disposable blank document.
const ps = require("photoshop");
const result = {host:require("uxp").host.version,version:config.version,archive:config.archive,panelWidth:config.panelWidth,requests:[],passed:false};
const sleep = ms => new Promise(ok=>setTimeout(ok,ms));
const el = id => document.getElementById(id);
const hasBottomPreview = () => Array.from(el("resultSection").children)
  .some(node=>node.tagName.toLowerCase()==="img" && node.getBoundingClientRect().height>0);
let externalWorkflow=true;
let simulateOffline=false;
let bridgeLaunches=0;
let bridgeStops=0;
let captureAddContent=false;
let liveJob;
let styleFixture;
const reviewIds=[];
let holdPreview, releasePreview;
const historyScene=config.scene==="history" || config.scene==="history-menu";
let exportsRequested=0;
async function renderExport(query,body){
  const {localFileSystem,formats}=require("uxp").storage;
  const folder=await localFileSystem.getEntryWithUrl(config.testFolder),i=++exportsRequested;
  await (await folder.createFile("canvas-"+i+".bin",{overwrite:false})).write(body,{format:formats.binary});
  await (await folder.createFile("history-request-"+i+".json",{overwrite:false})).write(JSON.stringify(query));
  for(let n=0;n<100;n++){
    const file=(await folder.getEntries()).find(f=>f.name==="history-response-"+i+".png");
    if(file)return {ok:true,arrayBuffer:()=>file.read({format:formats.binary})};
    await sleep(50);
  }
  throw Error("未收到导出的合成图片");
}
const readBridge = (url, options={}) => {
  const route = (options.method || "GET") + " " + url;
  if(simulateOffline && url.split("?")[0].endsWith("/health"))throw Error("连接测试：服务暂不可用");
  if(config.scene==="connection" && options.method==="POST" && url.endsWith("/shutdown")){
    bridgeStops++;
    simulateOffline=true;
    result.requests.push(route);
    return Promise.resolve({ok:true,json:async()=>({stopping:true,listener_closed:true})});
  }
  if(styleFixture && url.endsWith("/styles")){
    const reply=data=>Promise.resolve({ok:true,json:async()=>data});
    if(options.method!=="POST"){
      styleFixture.reads++;
      return reply({...styleFixture.catalog,styles:[styleFixture.preset]});
    }
    const body=JSON.parse(options.body), preset=styleFixture.preset;
    if(body.id!==preset.id || body.action!=="save" || body.revision!==preset.revision ||
       body.values.loras.length!==1 || body.values.loras[0].enabled!==true ||
       body.values.loras[0].name!==preset.loras[0].name || body.values.loras[0].strength!==preset.loras[0].strength)
      throw Error("保存请求没有保留 LoRA 勾选状态和强度");
    styleFixture.writes++;
    styleFixture.preset={...preset,...body.values,revision:"native-saved"};
    return reply({style:styleFixture.preset});
  }
  if(liveJob){
    const path=url.slice(config.bridgeOrigin.length);
    const reply=data=>Promise.resolve({ok:true,json:async()=>data});
    if(options.method==="POST" && path==="/jobs"){
      const size=new DataView(options.body).getUint32(0);
      const header=new Uint8Array(options.body,4,size);
      const meta=JSON.parse(decodeURIComponent(escape(String.fromCharCode(...header))));
      if(!meta.live || meta.width!==512 || meta.height!==512 || liveJob.submitted)throw Error("实时画布未正确提交");
      liveJob.submitted=true;
      return reply({id:"native-live-test"});
    }
    if(path==="/jobs/native-live-test" && options.method==="DELETE"){
      liveJob.released=true;
      return reply({});
    }
    if(path==="/jobs/native-live-test")return reply({state:liveJob.state,progress:liveJob.progress});
    if(path==="/jobs/native-live-test/cancel" && options.method==="POST"){
      liveJob.cancelled=true;
      return reply({cancelled:true});
    }
  }
  if(captureAddContent && route.endsWith("/context")){
    const request=JSON.parse(options.body);
    if(request.mode!=="add_object" || request.mask.join()!=="128,128,256,256")
      throw Error("添加内容没有把真实选区交给 Bridge");
    const target={left:128,top:128,right:384,bottom:384};
    const context={left:96,top:96,right:416,bottom:416};
    return Promise.resolve({ok:true,json:async()=>({target,context,invert:false})});
  }
  if(captureAddContent && options.method==="POST" && url.endsWith("/jobs")){
    const size=new DataView(options.body).getUint32(0);
    const data=new Uint8Array(options.body);
    const meta=JSON.parse(decodeURIComponent(escape(String.fromCharCode(...data.subarray(4,4+size)))));
    const pixelCount=320*320*meta.components, maskCount=256*256;
    if(meta.mode!=="add_object" || meta.mask.join()!=="32,32,256,256" || ![3,4].includes(meta.components) ||
       data.length!==4+size+pixelCount+maskCount || data.at(-1)!==255)
      throw Error("照片和蒙版未按真实选区打包");
    result.addContent={mode:meta.mode,context:[meta.width,meta.height],mask:meta.mask,components:meta.components,submitted:false};
    throw Error("验收到达任务提交前，未向 ComfyUI 发送");
  }
  if(historyScene){
    const livePixels=/\/jobs\/history-[01]\/pixels$/.test(url);
    if(livePixels || options.method==="POST" && (url.includes("/jobs/history-1/history-image?") || url.includes("/history/pixels?"))){
      const path=url.slice(config.bridgeOrigin.length);
      result.requests.push("本地像素验收 "+path);
      if(path==="/jobs/history-0/pixels" && holdPreview){
        holdPreview=false;
        return new Promise(resolve=>{releasePreview=()=>resolve(renderExport(path,new ArrayBuffer(0)));});
      }
      return renderExport(path,options.body || new ArrayBuffer(0));
    }
    const sample=reviewHistoryResponse(url.slice(config.bridgeOrigin.length),options.method || "GET",config.historyFixture,options.body,reviewIds);
    if(sample){result.requests.push("本地样例 "+route);return Promise.resolve(sample);}
  }
  if (!Object.prototype.hasOwnProperty.call(config.catalogResponses,route)) throw Error("Unexpected panel request: "+route);
  result.requests.push(route);
  if(config.scene==="connection" && url.endsWith("/health"))
    return Promise.resolve({ok:true,json:async()=>({...config.catalogResponses[route],managed_shutdown:true})});
  if(!externalWorkflow && route.endsWith("/workflows"))return Promise.resolve({ok:true,json:async()=>[]});
  if(!externalWorkflow && route.endsWith("/workflows/describe")){
    const spec=JSON.parse(options.body);
    if(spec.source!=="document" || JSON.stringify(spec.graph)!==JSON.stringify(config.catalogResponses[route].graph))
      throw Error("重新打开后未加载 PSD 内保存的工作流图");
    result.embeddedGraph=true;
  }
  return Promise.resolve({ok:true,json:async()=>config.catalogResponses[route]});
};
function bundled(name) {
  if(name==="uxp" && config.scene==="connection"){
    const uxp=require(name), fs=uxp.storage.localFileSystem;
    const folder=()=>fs.getEntryWithUrl(config.bridgeFolder);
    return {host:uxp.host,storage:{localFileSystem:{getFolder:folder,
      createPersistentToken:entry=>fs.createPersistentToken(entry),
      getEntryForPersistentToken:token=>fs.getEntryForPersistentToken(token),
    }},shell:{openPath:async path=>{
      const entry=await (await folder()).getEntry("start-bridge.cmd");
      if(path!==entry.nativePath || !simulateOffline)throw Error("启动的不是项目 Bridge 文件");
      bridgeLaunches++;
      setTimeout(()=>{simulateOffline=false;},450);
      return "";
    }}};
  }
  if(name==="uxp" && config.scene==="generation"){
    const uxp=require(name);
    return {host:uxp.host,storage:uxp.storage};
  }
  // PSJS owns a separate permission grant. Provide the same project folder a user selects in the CCX.
  if (name==="uxp" && (config.exchangeUrl || historyScene)) {
    const uxp=require(name), fs=uxp.storage.localFileSystem;
    return {host:uxp.host,storage:{formats:uxp.storage.formats,localFileSystem:{getFolder:()=>fs.getEntryWithUrl(config.exchangeUrl || config.testFolder)}}};
  }
  if (!name.startsWith("./")) return require(name);
  const key=name.slice(2);
  if (!(key in modules)) {
    modules[key]={};
    factories[key](modules[key],bundled,readBridge);
  }
  return modules[key];
}
let doc,dialog,opened,css,settings,settingsOpened;
try {
  for(let attempt=0;attempt<5 && !doc;attempt++){
    doc=await ps.app.createDocument({width:512,height:512,resolution:72,fill:config.scene==="frame"?"transparent":"white",name:"面板尺寸测试"});
    if(!doc)await sleep(400);
  }
  if(!doc)throw Error("Photoshop 未创建专用测试文档");
  let river,stone;
  if(config.regionScene)river=await doc.createLayer({name:"流水"});
  const chooseLayer=async layer=>{
    const [r]=await ps.action.batchPlay([{_obj:"select",_target:[{_ref:"layer",_id:layer.id}],makeVisible:false}],{});
    if(r._obj==="error")throw Error(String(r.message));
  };
  if(config.switchScene){stone=await doc.createLayer({name:"石桥"});await chooseLayer(river);}
  const paintThumbnail=async(layer,repaint=false)=>{
    const imaging=ps.imaging || ps.imaging_beta;
    const sample=config.thumbnailFixture[layer.name];
    const {area:[left,top,width,height]}=sample,color=repaint?sample.repaint:sample.color;
    const raw=new Uint8Array(width*height*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=(y*width+x)*4;
      raw.set(color,i);
      raw[i+3]=x>=width/4 && x<width/2 && y>=height/4 && y<height*3/4 ? 0 : x>=width/2 ? 128 : 255;
    }
    const data=await imaging.createImageDataFromBuffer(raw,{width,height,components:4,chunky:true,colorSpace:"RGB",colorProfile:"sRGB IEC61966-2.1"});
    try{await imaging.putPixels({documentID:doc.id,layerID:layer.id,imageData:data,replace:true,targetBounds:{left,top}});}
    finally{data.dispose();}
  };
  if(config.regionScene)for(const layer of [river,stone].filter(Boolean))await paintThumbnail(layer);
  if (config.scene==="frame") doc.activeLayers[0].name="Background";
  css=document.createElement("style");
  css.textContent=config.css;
  document.body.appendChild(css);
  dialog=document.createElement("dialog");
  if (config.scene!=="generation") dialog.style.height=config.dialogHeight+"px";
  dialog.innerHTML=config.html;
  document.body.appendChild(dialog);
  opened=dialog.uxpShowModal({title:config.title,size:{width:config.panelWidth+62,height:config.dialogHeight}});
  if(config.scene==="prompts")el("showNegative").checked=true;
  bundled("./entry.js");
  const status=el("status"), style=el("style"), action=el("generate");
  for (let i=0;i<60 && (!style.getAttribute("data-selected-style") || action.disabled);i++)
    await sleep(100);
  result.status=status.textContent;
  result.language=el("lang").value;
  result.strengthLabel=el("strengthLabel").textContent;
  result.connection=el("connection").textContent;
  result.startStyle=style.getAttribute("data-selected-style");
  if (action.disabled || !result.startStyle) throw Error("面板未就绪："+result.status+" "+el("documentState").textContent);
  if (result.strengthLabel!=="强度: ") throw Error("宿主默认语言错误："+result.strengthLabel);
  const click=async button=>{button.dispatchEvent(new Event("click",{bubbles:true})); await sleep(100);};
  const modeButtons=()=>Array.from(el("modeMenu").querySelectorAll(".panelButton"));
  const modeButton=name=>Array.from(el("modeMenu").children)
    .find(row=>row.querySelector("img")?.getAttribute("src")==="assets/"+name+"-dark.png")?.querySelector(".panelButton");
  await click(style);
  result.open=style.getAttribute("aria-expanded");
  const item=Array.from(el("styleMenu").children).find(i=>i.getAttribute("data-style-id")==="built-in/digital-artwork-xl.json");
  if (!item) throw Error("原版风格未出现在宿主列表中");
  await click(item.querySelector(".panelButton") || item);
  result.selected=style.getAttribute("data-selected-style");
  await click(el("generateStrengthDown"));
  result.strength=Number(el("strengthNumber").value);
  if (result.selected!=="built-in/digital-artwork-xl.json" || result.strength>=100 || result.strength<1)
    throw Error("宿主风格或强度点击未生效");
  el("strengthNumber").value="100";
  el("strengthNumber").dispatchEvent(new Event("change",{bubbles:true}));
  if(config.scene==="generation"){
    const savedStrength=async()=>{
      const [reply]=await ps.action.batchPlay([{_obj:"get",_target:[{_property:"generatorSettings"},{_ref:"document",_id:doc.id}]}],{});
      const data=reply.generatorSettings?.photoshopAIDiffusionGeneration?.json;
      return data?JSON.parse(data).state.strength:undefined;
    };
    for(let n=0;n<30 && await savedStrength()!==100;n++)await sleep(50);
    if(await savedStrength()!==100)throw Error("强度初值未保存");
    const slider=el("strength"), handle=el("strengthHandle").getBoundingClientRect(), track=slider.getBoundingClientRect();
    const pointer=(target,type,clientX)=>{
      const event=new Event(type,{bubbles:true,cancelable:true});
      for(const [key,value] of Object.entries({button:0,pointerId:71,clientX}))Object.defineProperty(event,key,{value});
      target.dispatchEvent(event);
    };
    // A synthetic pointer has no native capture. The remaining event flow runs in the real UXP panel.
    slider.setPointerCapture=()=>{};
    pointer(slider,"pointerdown",handle.left+handle.width/2);
    for(const fraction of [.8,.6,.45])pointer(document,"pointermove",track.left+track.width*fraction);
    await sleep(250);
    const shown=Number(el("strengthNumber").value);
    if(shown>=100 || await savedStrength()!==100)throw Error("拖动未更新显示，或在拖动时写入了 PSD");
    pointer(document,"pointerup",track.left+track.width*.45);
    for(let n=0;n<30 && await savedStrength()!==shown;n++)await sleep(50);
    if(await savedStrength()!==shown)throw Error("松开滑块后没有保存最终强度");
    result.strengthGesture={duringDrag:100,displayed:shown,afterRelease:await savedStrength()};
    el("strengthNumber").value="100";
    el("strengthNumber").dispatchEvent(new Event("change",{bubbles:true}));
    await sleep(150);
  }
  if(config.regionScene){
    const box=el("conditioning");
    if(config.switchScene){el("positive").value="雨后的河岸";el("positive").dispatchEvent(new Event("input",{bubbles:true}));}
    await click(el("addRegion"));
    const text=el("regionalPositive");text.value="流水";text.dispatchEvent(new Event("input",{bubbles:true}));
    await click(el("addControl"));
    const menus=()=>Array.from(box.querySelectorAll("select"));
    const mode=menus()[0];mode.value="segmentation";mode.dispatchEvent(new Event("change",{bubbles:true}));
    const more=()=>box.querySelector(".controlMore");
    const expanded=()=>more().getAttribute("aria-expanded");
    if(expanded()!=="false" || box.querySelector(".controlAdvanced"))throw Error("高级设置应默认收拢");
    await click(more());
    const from=Array.from(box.querySelectorAll(".panelButton")).find(b=>b.title==="Generate segmentation control layer from current regions");
    if(!from || from.disabled || menus()[2].value!==String(doc.activeLayers[0].id))throw Error("区域分割控制层的按钮或作用范围不符");
    const rect=node=>{const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round);};
    result.regionUI={prompt:el("regionalPositive").value,mode:menus()[0].value,scope:menus()[2].value,
      button:from.title,fromRegionsInDetails:!!box.querySelector(".controlAdvanced .controlActionText"),advancedOpened:expanded()==="true"};
    await click(more());
    result.regionUI.collapsed=expanded()==="false" && !box.querySelector(".controlAdvanced");
    // Collapsing the native controls replaces this row. Wait for UXP to lay out its replacement.
    for(let n=0;n<30 && !box.querySelector(".controlPreset")?.getBoundingClientRect().width;n++)await sleep(100);
    result.regionUI.bar=rect(box.querySelector(".controlBar"));
    result.regionUI.preset=rect(box.querySelector(".controlPreset"));
    result.regionUI.icons={};
    for(const image of box.querySelector(".controlBar").querySelectorAll("img")){
      const name=image.getAttribute("src").split("/").pop();
      result.regionUI.icons[name]=rect(image);
    }
    const moreRect=rect(more()), sliderRect=result.regionUI.preset;
    if(sliderRect[0]+sliderRect[2]>moreRect[0])throw Error("预设滑块遮挡了高级设置："+JSON.stringify({sliderRect,moreRect}));
    if(config.scene.startsWith("control-values")){
      await click(more());
      const custom=box.querySelector(".controlCustom");
      custom.checked=true;custom.dispatchEvent(new Event("input",{bubbles:true}));
      const value=box.querySelector(".controlAmount");value.value="38";value.dispatchEvent(new Event("input",{bubbles:true}));
      const key=(el,k)=>el.dispatchEvent(new KeyboardEvent("keydown",{key:k,bubbles:true}));
      const low=box.querySelector(".intervalStart"),high=box.querySelector(".intervalEnd");
      key(low,"Home");key(high,"End");
      for(let i=0;i<2;i++)key(low,"ArrowRight");
      for(let i=0;i<4;i++)key(high,"ArrowLeft");
      const rows=Array.from(box.querySelectorAll(".controlValueRow"));
      result.regionUI.values=rows.map(r=>r.textContent);

      if(!result.regionUI.values[0].includes("0.76") || !result.regionUI.values[1].includes("0.10") ||
         !result.regionUI.values[1].includes("0.80"))throw Error("控制值未显示："+JSON.stringify(result.regionUI.values));
    }
    if(!result.regionUI.collapsed || result.regionUI.preset[2]<40 || result.regionUI.bar[3]>36)throw Error("紧凑行或预设滑块尺寸不符："+JSON.stringify(result.regionUI));
  }
  if(config.switchScene){
    await chooseLayer(stone);await sleep(350);await click(el("addRegion"));
    const edit=el("regionalPositive");edit.value="石拱桥";edit.dispatchEvent(new Event("input",{bubbles:true}));
    if(config.scene==="region-common")await click(el("conditioning").querySelector('[data-region="0"]'));
    await sleep(200);
    const area=el("prompts"), root=el("positive"), shown=area.getAttribute("data-region-active")==="true";
    const choices=Array.from(area.querySelectorAll(".regionChoice")).map(b=>b.getAttribute("aria-label"));
    const expected=shown?["流水","雨后的河岸"]:["流水","石拱桥"];
    if(config.scene==="region-repaint"){
      const thumb=()=>area.querySelector('[data-thumbnail-layer="'+stone.id+'"]');
      const before=thumb().getAttribute("src"),oldState=doc.activeHistoryState.id;
      await paintThumbnail(stone,true);
      for(let i=0;i<40 && thumb().getAttribute("src")===before;i++)await sleep(100);
      if(thumb().getAttribute("src")===before || doc.activeLayers[0].id!==stone.id || edit.value!=="石拱桥")
        throw Error("改色后缩略图未更新或编辑区域已切换 "+oldState+"/"+doc.activeHistoryState.id);
      result.repaint={layer:stone.id,previousHistory:oldState,currentHistory:doc.activeHistoryState.id};
    }
    if(shown!==(config.scene!=="region-common") || expected.some(s=>!choices.includes(s)) ||
       el("conditioning").querySelector(".controlBar") || !area.querySelector(".regionControlIcon"))
      throw Error("活动区域与非活动摘要不符："+JSON.stringify(choices));
    const rect=e=>{const b=e.getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(Math.round);};
    const toggle=el("regionMask");
    const activeMode=["region-only","region-refine"].includes(config.scene);
    let menuLabels=[];
    if(activeMode){
      await click(toggle);
      if(config.scene==="region-refine"){
        el("strengthNumber").value="55";el("strengthNumber").dispatchEvent(new Event("change",{bubbles:true}));
      }
      await click(el("mode"));menuLabels=modeButtons().map(b=>b.getAttribute("aria-label"));
      await click(modeButtons()[1]);
      if(el("customInpaint").style.display!=="flex")throw Error("当前区域自定义设置未显示");
      await click(el("mode"));await click(modeButtons()[0]);
    }
    result.regionButton={rect:rect(toggle),tip:toggle.title,operation:el("generateLabel").textContent,choices:menuLabels};
    if(toggle.disabled || toggle.getAttribute("aria-pressed")!==String(activeMode))throw Error("活动图层开关状态错误");
    if(config.scene==="region-only"){
      const base=Array.from(doc.layers).find(l=>l.id!==river.id && l.id!==stone.id);
      await chooseLayer(base);await sleep(450);
      if(!toggle.disabled || el("generateLabel").textContent!=="生成")throw Error("未绑定图层仍使用区域生成");
      await chooseLayer(stone);await sleep(450);
      if(toggle.disabled || el("generateLabel").textContent!==result.regionButton.operation)throw Error("返回绑定图层后未恢复区域开关");
      result.regionButton.unlinkedLayerDisabled=true;
    }
    const header=rect(el("regionAbove").querySelector(".regionHeader")), editor=rect(shown?edit:root);
    const previews=Array.from(area.querySelectorAll(".regionPreview")).map(rect);
    if(header[3]!==33 || editor[3]!==config.regionEditorHeight || previews.length!==2 || previews.some(r=>r[3]!==35))
      throw Error("区域编辑器或摘要行高度与原版不符："+JSON.stringify({header,editor,previews}));
    const thumbs=Array.from(area.querySelectorAll("[data-thumbnail-layer]"));
    if(thumbs.length!==2 || thumbs.some(img=>img.className!=="regionThumbnail"))
      throw Error("图层缩略图缺失："+JSON.stringify(thumbs.map(img=>[img.getAttribute("src"),img.title])));
    const thumbnails=Object.fromEntries(thumbs.map(img=>[Number(img.getAttribute("data-thumbnail-layer"))===river.id?"流水":"石桥",rect(img)]));
    result.regionEditor={thumbnails,header,editor,previews,active:shown?edit.value:root.value,choices,selectedLayer:doc.activeLayers[0].id,scopedControls:true};
  }
  if(historyScene){
    const history=el("history"),fixture=config.historyFixture;
    const icons=[el("generateIcon"),el("queueIcon")],writes=[0,0];
    const originals=icons.map(icon=>icon.setAttribute);
    icons.forEach((icon,i)=>{icon.setAttribute=function(name,value){
      if(name==="src" && this.getAttribute(name)===value)writes[i]++;
      return originals[i].call(this,name,value);
    };});
    const active=doc.activeLayers[0].id;
    const canvasLayer=()=>Array.from(doc.layers).find(l=>l.name.startsWith("[预览]"));
    const waitForPreview=async expected=>{
      const matches=()=>expected?!!canvasLayer()?.allLocked:!canvasLayer();
      for(let n=0;n<40 && !matches();n++)await sleep(100);
      if(!matches())throw Error("画布预览状态不符："+JSON.stringify({expected,status:status.textContent,
        layers:Array.from(doc.layers,l=>({id:l.id,name:l.name,locked:l.allLocked})),
        current:doc.activeLayers[0]?.id,selected:!!history.querySelector(".historySelected")}));
    };
    el("positive").value=fixture.metadata.prompt;el("negative").value=fixture.metadata.negative_prompt;
    for(let i=0;i<2;i++){
      if(i===1)history.scrollTop=0;
      await click(action);
      for(let n=0;n<40 && history.querySelectorAll(".historyThumb").length<=i;n++)await sleep(100);
    }
    await sleep(100);
    if(history.scrollTop>2)
      throw Error("结果返回后最新历史没有留在顶部："+history.scrollTop);
    result.historyFollowsResult=true;
    icons.forEach((icon,i)=>{icon.setAttribute=originals[i];});
    if(writes.some(Boolean))throw Error("生成期间重复写入未变化的图标："+writes);
    result.duplicateIconWrites=writes;
    await waitForPreview(true);
    await sleep(150);
    if(doc.activeLayers[0].id!==active || !canvasLayer().allLocked)
      throw Error("画布预览改变了当前图层或未锁定："+JSON.stringify({active,now:doc.activeLayers[0].id,locked:canvasLayer().allLocked,status:status.textContent}));
    await click(history.querySelector(".historySelected").children[0]);
    await waitForPreview(false);
    await sleep(300);
    holdPreview=true;
    const first=history.querySelectorAll(".historyThumb")[1].children[0];
    await click(first);
    for(let n=0;n<30 && !releasePreview;n++)await sleep(100);
    if(!releasePreview)throw Error("历史图像下载没有进入延迟测试");
    await sleep(300);
    await click(first);
    if(history.querySelector(".historySelected") || canvasLayer())throw Error("下载期间未能取消选中");
    await click(history.querySelectorAll(".historyThumb")[0].children[0]);
    await waitForPreview(true);
    const newest=canvasLayer().id;
    releasePreview();
    await sleep(500);
    if(canvasLayer()?.id!==newest)throw Error("较早的下载覆盖了当前预览");
    result.canvasPreview={automatic:true,toggled:true,locked:canvasLayer().allLocked,sourceLayerPreserved:true,
      cancelWhileDownloading:true,staleDownloadIgnored:true};
    result.thumbnails=history.querySelectorAll(".historyThumb").length;
    for(let n=0;n<30 && !history.querySelector(".historyThumb")?.getBoundingClientRect().width;n++)await sleep(100);
    const origin=history.getBoundingClientRect();
    result.historyGeometry=Array.from(history.querySelectorAll(".historyHeader,.historyThumb"),node=>{
      const r=node.getBoundingClientRect();
      return [r.left-origin.left,r.top-origin.top+history.scrollTop,r.width,r.height].map(Math.round);
    });
    result.header=history.querySelector(".historyHeader")?.textContent;
    if(result.thumbnails!==2 || result.header!==fixture.header)throw Error("历史记录不符："+status.textContent);
    const menu=el("historyMenu");
    for(let n=0;n<20 && !history.querySelector(".historySelected");n++)await sleep(100);
    const selected=history.querySelector(".historySelected");
    if(!selected)throw Error("宿主未标记选中项："+JSON.stringify({status:status.textContent,
      buttons:Array.from(history.querySelectorAll(".historyHit"),b=>b.getAttribute("aria-pressed")),
      layers:Array.from(doc.layers,l=>[l.name,l.allLocked]),result:el("result").style.display}));
    if(hasBottomPreview())
      throw Error("生成历史下方仍有额外的预览区域");
    const context=selected.querySelector(".historyContext");
    if(!context)throw Error("缩略图缺少菜单按钮："+selected.style.width+" / "+status.textContent);
    await click(context.children[0]);
    result.historyActions=Array.from(menu.querySelectorAll(".panelButton"),b=>[b.textContent,!b.disabled]);
    if(JSON.stringify(result.historyActions)!==JSON.stringify(fixture.actions))throw Error("历史菜单不符："+JSON.stringify(result.historyActions));
    await click(menu.querySelector('[data-history-command="seed"]'));
    if(!el("fixedSeed").checked || Number(el("seed").value)!==43)throw Error("复制种子未恢复 43");
    if(el("status").textContent)throw Error("历史操作产生宿主错误："+el("status").textContent);
    result.seed=Number(el("seed").value);
    if(JSON.stringify(result.historyGeometry.slice(1))!==JSON.stringify(fixture.rects.slice(1)))
      throw Error("缩略图尺寸或坐标与原版不符："+JSON.stringify(result.historyGeometry));
    if(config.scene==="history-menu"){
      selected.children[0].dispatchEvent(new Event("contextmenu",{bubbles:true,cancelable:true}));
      await sleep(100);
      if(menu.style.display!=="flex")throw Error("右键菜单未打开");
    }
  }
  if (config.scene==="graph") {
    await click(el("workspace"));
    await click(el("chooseGraph"));
    const fields=()=>Array.from(el("graphParams").querySelectorAll("[data-graph-param]"));
    for(let i=0;i<40 && !fields().length;i++) await sleep(100);
    const steps=fields().find(p=>p.getAttribute("aria-label")==="Steps");
    if(!steps)throw Error("未显示工作流参数："+status.textContent);
    const up=steps.parentElement.querySelector(".stepButtons button");
    await click(up); await click(up);
    result.editedSteps=Number(steps.value);
    if(result.editedSteps!==14)throw Error("工作流步进按钮未递增两次");
    await click(el("graphParams").querySelector(".graphReset"));
    result.parameters=Object.fromEntries(fields().map(p=>[p.getAttribute("data-graph-param"),p.value]));
    if(Number(result.parameters["2. Detail/2. Steps"])!==12)throw Error("工作流默认步数未恢复");
    await click(el("mode"));
    result.actions=Array.from(el("graphModeMenu").children,b=>b.children[1].textContent);
    if(result.actions.join("/")!=="生成/实时生成/生成动画" || el("graphModeMenu").style.display==="none")throw Error("生成菜单与原版不符");
    await click(el("mode"));
  }
  if (config.scene==="animation" || config.scene==="frame") {
    await click(el("workspace"));
    await click(el("chooseAnimation"));
    result.batchCaption=el("batchCaption").textContent;
    result.action=el("generateLabel").textContent;
    if (el("workspace").value!=="animation" || result.action!=="生成动画" || result.batchCaption!=="完整动画")
      throw Error("宿主未切换至完整动画");
    el("animationQuality").value="quality";
    el("animationQuality").dispatchEvent(new Event("change",{bubbles:true}));
    result.quality=el("animationQuality").value;
    if (result.quality!=="quality") throw Error("宿主采样质量未切换");
    el("animationQuality").value="fast";
    el("animationQuality").dispatchEvent(new Event("change",{bubbles:true}));
  }
  if (config.scene==="frame") {
    await click(el("frameModeLabel"));
    await sleep(700);
    result.action=el("generateLabel").textContent;
    const bounds=doc.activeLayers[0].bounds;
    result.target=Number(el("animationTarget").value);
    result.emptyTarget=(bounds.left===bounds.right || bounds.top===bounds.bottom) && el("animationImage").style.display==="none";
    if (result.action!=="生成单帧" || !result.emptyTarget || result.target!==doc.activeLayers[0].id || el("status").textContent)
      throw Error("宿主未正确显示空白目标层："+el("status").textContent);
  }
  switch(config.scene){
    case "connection":
    case "diffusion-settings":
    case "interface-settings":
    case "performance-settings":
    case "plugin-settings":
    case "style-settings": {
      dialog.close();await opened;opened=undefined;
      settings=el("settingsDialog");
      if(!settings)throw Error("缺少独立设置窗口");
      const open=settings.uxpShowModal.bind(settings);
      settings.uxpShowModal=options=>{
        result.settingsWindow=options.title==="配置图像扩散";
        settingsOpened=open({...options,title:config.title});
        return settingsOpened;
      };
      await click(el("settingsToggle"));
      if(!result.settingsWindow || settings.parentElement!==document.body)throw Error("设置没有打开为独立窗口");
      for(const [tab,page] of [["interfaceTab","interfaceSettings"],["diffusionTab","diffusionSettings"],["performanceTab","performanceSettings"],["pluginTab","pluginSettings"],["connectionTab","connectionSettings"]]){
        await click(el(tab));
        if(el(page).style.display!=="block")throw Error("设置页没有切换："+page);
      }
      if(config.scene==="connection"){
        simulateOffline=true;
        await click(el("connect"));
        for(let i=0;i<50 && bridgeLaunches===0;i++)await sleep(100);
        if(bridgeLaunches!==1 || el("connect").textContent!=="正在启动…")throw Error("中转服务未进入启动状态");
        for(let i=0;i<50 && !el("connection").textContent.startsWith("已连接");i++)await sleep(100);
        if(bridgeLaunches!==1 || !el("connection").textContent.startsWith("已连接"))throw Error("中转服务就绪后未自动连接");
        await click(el("connect"));
        if(bridgeLaunches!==1 || !el("connection").textContent.startsWith("已连接") || el("serverUrl").disabled)throw Error("在线重连不应再启动中转服务");
        result.bridgeStart={launches:bridgeLaunches,automaticConnect:true};
        const until = async (check, message) => {
          for(let i=0;i<60;i++){
            if(check())return;
            await sleep(100);
          }
          throw Error(message+"："+el("bridgeControlError").textContent);
        };
        if(el("bridgeStatus").textContent!=="运行中" || el("bridgeStop").disabled || el("bridgeRestart").disabled)
          throw Error("连接页未显示运行中的 Bridge 控件");
        await click(el("bridgeStop"));
        await until(()=>!el("bridgeStart").disabled && el("bridgeStatus").textContent==="未运行","Bridge 未停止");
        const connectCount=()=>result.requests.filter(r=>r.endsWith("/connect")).length;
        const earlierConnects=connectCount();
        await click(el("bridgeStart"));
        await until(()=>!el("bridgeRestart").disabled && el("bridgeStatus").textContent==="运行中","Bridge 未独立启动");
        if(bridgeLaunches!==2 || connectCount()!==earlierConnects ||
           el("connection").textContent.startsWith("已连接"))throw Error("独立启动不应连接 ComfyUI");
        await click(el("connect"));
        await until(()=>!el("bridgeRestart").disabled && el("connection").textContent.startsWith("已连接"),"连接 ComfyUI 失败");
        await click(el("bridgeRestart"));
        await until(()=>!el("bridgeRestart").disabled && el("connection").textContent.startsWith("已连接"),"重启后未恢复连接");
        if(bridgeLaunches!==3 || bridgeStops!==2)throw Error("Bridge 启停按钮调用次数不符");
        result.bridgeManagement={starts:bridgeLaunches,stops:bridgeStops,restartReconnected:true};
      }else if(config.scene==="style-settings"){
        await click(el("editStyles"));
        for(let i=0;i<40 && !el("styleEditor").querySelector("select");i++)await sleep(100);
        const picker=el("styleEditor").querySelector("select");
        if(!picker || picker.value!==style.getAttribute("data-selected-style"))
          throw Error("风格下拉与当前风格不符："+picker?.value);
        await sleep(200);
        result.styleFields=Array.from(el("styleEditor").querySelectorAll("textarea,.settingsStyleHelp,.settingsStyleLabel"),node=>{
          const r=node.getBoundingClientRect();return [node.tagName,r.y,r.height];
        });
      }else{
        const tab={ "diffusion-settings":"diffusionTab","interface-settings":"interfaceTab",
          "performance-settings":"performanceTab","plugin-settings":"pluginTab"}[config.scene];
        await click(el(tab));
      }
      break;
    }
    case "live": {
      await click(el("workspace"));await click(el("chooseLive"));
      const set=(id,value)=>{
        el(id).value=String(value);
        el(id).dispatchEvent(new Event("change",{bubbles:true}));
      };
      set("liveSeed",4294967295);
      await click(el("seedDown"));
      if(el("liveSeed").value!=="4294967294")throw Error("实时种子减量错误");
      await click(el("seedUp"));
      if(el("liveSeed").value!=="4294967295")throw Error("实时种子增量错误");
      set("liveSeed",42);
      set("livePercent",30);
      await click(el("strengthUp"));
      if(Number(el("livePercent").value)<=30)throw Error("实时强度增量错误");
      await click(el("strengthDown"));
      set("livePercent",30);
      const icons=Array.from(document.querySelectorAll("#liveActions .commandArt img, #liveParams .iconCommand img"));
      const steps=Array.from(el("liveParams").querySelectorAll(".stepFace"));
      const rect=node=>{const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height];};
      result.liveFields={icons:icons.map(rect),steps:steps.map(rect),inputs:[rect(el("livePercent")),rect(el("liveSeed"))]};
      if(icons.length!==6 || result.liveFields.icons.some(r=>r[2]!==16 || r[3]!==16) ||
         steps.length!==4 || result.liveFields.steps.some(r=>r[2]!==14 || r[3]!==11))
        throw Error("实时图标或步进箭头尺寸错误："+JSON.stringify(result.liveFields));
      break;
    }
    case "upscale":
      await click(el("workspace"));await click(el("chooseUpscale"));
      break;
    case "styles":
    case "styles-narrow": {
      const prompt=el("positive"), menu=el("styleMenu");
      prompt.style.height="220px";
      prompt.value="雨后小路";
      await sleep(100);
      const height=prompt.getBoundingClientRect().height;
      await click(style);
      const rect = node => {
        const r=node.getBoundingClientRect();
        return {left:r.x,top:r.y,bottom:r.y+r.height,w:r.width,h:r.height};
      };
      const measure=()=>{
        const rows=Array.from(menu.children).filter(row=>row.getAttribute("role")==="option");
        return {menu:rect(menu), face:rect(el("styleFace")), prompt:rect(prompt),
          icons:rows.map(row=>rect(row.querySelector("img"))), rows:rows.map(row=>rect(row))};
      };
      const open=measure();
      if(Math.abs(open.menu.left-open.face.left)>1 || Math.abs(open.menu.w-open.face.w)>1 ||
          open.menu.top<open.face.bottom-1 || open.prompt.top<open.menu.bottom-1 ||
          open.icons.length<2 || open.icons.some(icon=>icon.w!==16 || icon.h!==16) ||
          open.rows.some(row=>row.h!==26))
        throw Error("风格菜单尺寸或与提示词的位置不符："+JSON.stringify(open));
      const choice=menu.querySelector("[data-style-id=\x27built-in/digital-artwork-xl.json\x27]");
      await click(choice.querySelector(".panelButton") || choice);
      if(menu.style.display!=="none" || prompt.value!=="雨后小路" || rect(prompt).h!==height)
        throw Error("关闭风格后未保留提示词和高度："+JSON.stringify({display:menu.style.display,text:prompt.value,height,after:rect(prompt).h}));
      await click(style);
      result.styleMenu=measure();
      break;
    }
    case "prompts": {
      const grip=el("promptGrip");
      for(let i=0;i<40 && Number(grip.getAttribute("aria-valuenow"))!==4;i++){
        const key=new Event("keydown",{bubbles:true,cancelable:true});
        Object.defineProperty(key,"key",{value:Number(grip.getAttribute("aria-valuenow"))<4?"ArrowDown":"ArrowUp"});
        grip.dispatchEvent(key);
      }
      if(el("negativeField").style.display!=="block" || grip.getAttribute("aria-valuenow")!=="4")
        throw Error("正负提示词面板未进入对照状态");
      const long="画面保留原始构图和色彩。".repeat(64)+"最后一行";
      for(const id of ["positive","negative","regionalPositive"]){
        const field=el(id), previous=field.value;field.value=long;
        if(field.value!==long)throw Error(id+" 提示词在 "+field.value.length+" 字处被截断");
        field.value=previous;
      }
      result.promptCharacters=long.length;
      break;
    }
    case "queue":
      await click(el("queueToggle"));
      el("fixedSeed").checked=true;
      el("seed").value="42";
      const enqueue=el("enqueue");
      enqueue.dispatchEvent(new Event("change",{bubbles:true}));
      if(el("seed").disabled || el("seed").value!=="42")throw Error("队列未设置固定种子");
      break;
    case "modes":
    case "inpaint-capture":
    case "custom": {
      const px=_value=>({_unit:"pixelsUnit",_value});
      const [selected]=await ps.action.batchPlay([{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],
        to:{_obj:"rectangle",top:px(128),left:px(128),bottom:px(384),right:px(384)}}],{});
      if(selected._obj==="error")throw Error(selected.message);
      document.dispatchEvent(new Event("pointerenter"));
      for(let i=0;i<30 && el("modeMenu").children.length<=3;i++)await sleep(100);
      if(el("modeMenu").children.length<=3)throw Error("未识别测试选区");
      await click(el("mode"));
      if(config.scene==="custom")await click(modeButtons().at(-1));
      if(config.scene==="modes"){
        const rows=Array.from(el("modeMenu").children);
        result.modeRows=rows.map(row=>{
          const box=row.getBoundingClientRect(), icon=row.querySelector("img").getBoundingClientRect();
          return {label:row.querySelector(".panelButton").getAttribute("aria-label"),height:box.height,
            icon:[icon.width,icon.height],offset:icon.left-box.left};
        });
        if(result.modeRows.length!==8 || result.modeRows.some(r=>r.height!==26 || r.icon.join()!=="16,16" || r.offset>14))
          throw Error("重绘菜单图标或行尺寸不符："+JSON.stringify(result.modeRows));
      }
      if(config.scene==="inpaint-capture"){
        const button=modeButton("inpaint-add_object");
        if(!button)throw Error("没有找到添加内容");
        await click(button);
        captureAddContent=true;
        await click(action);
        for(let i=0;i<50 && !status.textContent;i++)await sleep(100);
        if(!result.addContent || !status.textContent.includes("验收到达任务提交前"))throw Error("添加内容失败："+status.textContent);
        status.textContent="";
      }
      break;
    }
  }
  if(config.scene.startsWith("control-values")){
    await sleep(200);
    const box=el("conditioning"), rr=node=>{const b=node.getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(Math.round);};
    result.regionUI.range=rr(box.querySelector(".intervalTrack"));
    if(result.regionUI.range[2]<40)throw Error("范围滑块没有可见宽度");
    for(const img of box.querySelector(".controlBar").querySelectorAll("img")){
      result.regionUI.icons[img.getAttribute("src").split("/").pop()]=rr(img);
    }
  }
  const showIcons=()=>{
    for (const img of dialog.querySelectorAll("img")) {
      const asset=config.icons[img.getAttribute("src")];
      if (asset) img.setAttribute("src",asset);
    }
  };
  showIcons();
  await sleep(200);
  result.rects={};
  const controls=["workspace","generate","queueToggle","progress"];
  if(config.scene==="graph") controls.push("workflow","importWorkflow","saveWorkflow","deleteWorkflow","openComfy","graphSettings","graphParams","mode");
  else {
    controls.push("style","settingsToggle","positive","strength","strengthValue","strengthNumber","addControl");
    controls.push(...(["animation","frame"].includes(config.scene)?["animationQuality","batchModeLabel","frameModeLabel"]:["addRegion","mode"]));
  }
  if(historyScene)controls.push("history");
  if(config.scene==="history-menu")controls.push("historyMenu");
  if (config.scene==="frame") controls.push("animationTarget");
  const views={connection:"connectionSettings", "style-settings":"styleEditor", "diffusion-settings":"diffusionSettings",
    "interface-settings":"interfaceSettings", "performance-settings":"performanceSettings", "plugin-settings":"pluginSettings", styles:"styleMenu", "styles-narrow":"styleMenu", modes:"modeMenu",queue:"queueOptions",
    history:"history", "history-menu":"historyMenu"};
  if(views[config.scene])controls.push(views[config.scene]);
  if(result.settingsWindow)controls.splice(0,controls.length,"settingsLayout","settingsNav","settingsFooter",views[config.scene]);
  if(config.scene==="connection")controls.push("bridgeStatus","bridgeStart","bridgeStop","bridgeRestart");
  if(config.scene==="interface-settings"){
    if(el("lang").disabled || el("showNegative").disabled)throw Error("界面设置应该可用");
    controls.push("languageLabel","lang","negativeLabel","showNegative");
  }
  if(config.scene==="diffusion-settings"){
    if(el("source").disabled)throw Error("图像来源下拉应该可用");
    controls.push("sourceLabel","source");
  }
  if(config.scene==="live")controls.splice(0,controls.length,"workspace","livePlay","liveStrength","positive");
  if(config.scene==="upscale")controls.splice(0,controls.length,"workspace","upscaler","upscaleOptions","generate","progress");
  for (const id of controls) {
    const r=el(id).getBoundingClientRect();
    if (!(r.width>0 && r.height>0)) throw Error("控件不可见："+id);
    result.rects[id]=[r.x,r.y,r.width,r.height];
  }
  if(config.scene==="generation"){
    const {generate,mode}=result.rects;
    if(generate[1]!==mode[1] || generate[3]!==mode[3])throw Error("生成按钮与右侧展开按钮的外框没有对齐");
    const queueIcon=el("queueIcon").getBoundingClientRect();
    if(queueIcon.width!==23 || queueIcon.height!==23)throw Error("队列图标显示尺寸不符");
  }
  require("fs").writeFileSync(config.ready,JSON.stringify(result.rects),"utf8");
  await sleep(2500);
  const shot=async name=>{
    const fs=require("fs"),base=config.ready.replace(/ready\.json$/,name);
    await sleep(200);
    fs.writeFileSync(base+".ready","1","utf8");
    const folder=await require("uxp").storage.localFileSystem.getEntryWithUrl(config.testFolder);
    for(let i=0;i<40;i++){
      if((await folder.getEntries()).some(f=>f.name===name+".captured"))return;
      await sleep(100);
    }
    throw Error("缺少实机截图："+name);
  };
  if(config.scene==="live"){
    const until=async check=>{
      for(let i=0;i<60;i++){if(check())return;await sleep(100);}
      throw Error("实时进度或取消验证超时 · "+el("liveProgress").textContent+" · "+el("status").textContent);
    };
    liveJob={state:"queued",progress:0};
    await click(el("livePlay"));
    await until(()=>el("liveProgress").textContent==="排队中");
    liveJob.state="running";liveJob.progress=.42;
    await until(()=>el("liveProgress").textContent==="正在生成 · 42%");
    const bar=el("liveProgressBar").getBoundingClientRect();
    const fill=el("liveProgressFill").getBoundingClientRect();
    if(bar.width<100 || bar.height<3 || Math.abs(fill.width/bar.width-.42)>.01)
      throw Error("实时生成进度条与显示百分比不符");
    showIcons();
    await shot("live-progress");
    await click(el("livePlay"));
    await until(()=>liveJob.released && el("liveStatus").style.display==="none");
    if(!liveJob.cancelled)throw Error("实时停止未取消本次任务");
    result.liveRun={queued:true,runningPercent:42,bar:[bar.x,bar.y,bar.width,bar.height],cancelled:true,submittedToComfyUI:false};
  }
  if(settingsOpened){
    await click(el("settingsOk"));
    await settingsOpened;
    settingsOpened=undefined;
    if(config.scene==="style-settings"){
      const catalog=config.catalogResponses["GET "+config.bridgeOrigin+"/styles"];
      const original=catalog.styles.find(entry=>entry.id===style.getAttribute("data-selected-style"));
      const lora={name:catalog.loras[0] || "LoRA-test.safetensors",strength:.4,enabled:false};
      styleFixture={catalog,preset:{...original,builtin:false,name:"LoRA 保存验收",revision:"native-initial",loras:[lora]},reads:0,writes:0};
      await click(el("settingsToggle"));
      const checkbox=()=>el("styleEditor").querySelector('input[type="checkbox"]');
      for(let i=0;i<40 && !checkbox();i++)await sleep(100);
      if(!checkbox() || checkbox().checked)throw Error("测试 LoRA 没有以关闭状态打开");
      checkbox().checked=true;
      await click(el("settingsOk"));
      for(let i=0;i<40 && styleFixture.writes!==1;i++)await sleep(100);
      if(styleFixture.writes!==1)throw Error("点确定后没有保存 LoRA："+el("styleEditor").textContent);
      await settingsOpened;
      settingsOpened=undefined;
      // The host modal can finish its close animation before the panel's session promise settles.
      await sleep(150);
      await click(el("settingsToggle"));
      for(let i=0;i<40 && (styleFixture.reads<2 || !checkbox()?.checked);i++)await sleep(100);
      if(styleFixture.reads<2 || !checkbox()?.checked)
        throw Error("重新打开设置时 LoRA 未保持勾选："+JSON.stringify({reads:styleFixture.reads,
          writes:styleFixture.writes,stored:styleFixture.preset.loras[0].enabled,visible:checkbox()?.checked}));
      await shot("style-lora-reopen");
      await click(el("settingsOk"));
      await settingsOpened;
      settingsOpened=undefined;
      if(styleFixture.writes!==1)throw Error("风格未修改时重复写盘");
      result.loraSettings={enabledAfterReopen:true,strength:styleFixture.preset.loras[0].strength,
        reads:styleFixture.reads,writes:styleFixture.writes};
    }
    settings.remove();
  }
  if(config.scene==="generation" && bundled("./generation.js").generationSettings){
    const strengthField=el("strengthNumber");
    const changeStrength=value=>{
      strengthField.value=String(value);
      strengthField.dispatchEvent(new Event("change",{bubbles:true}));
    };
    changeStrength(30);
    await sleep(100);
    const main=el("generateFace").getBoundingClientRect(), arrow=el("modeFace").getBoundingClientRect();
    if(el("generateLabel").textContent!=="优化" || main.top!==arrow.top || main.height!==arrow.height)
      throw Error("优化按钮与右侧三角未对齐");
    showIcons();
    await shot("generation-refine");
    changeStrength(100);
    if(el("panelScroll")){
      dialog.close();await opened;opened=undefined;
      dialog.style.height="465px";
      opened=dialog.uxpShowModal({title:config.title,size:{width:422,height:465}});
      const viewport=el("panelScroll");
      const host=document.createElement("div");
      host.className="panelHost";
      host.style.width="301px";host.style.height="349px";host.style.flexShrink="0";
      const layout=el("panelLayout");
      dialog.insertBefore(host,layout);host.appendChild(layout);
      simulateOffline=true;
      await click(el("connect"));
      const error=el("connectionError");
      const reconnect=el("mainConnect");
      const notice=el("connectionNotice");
      for(let n=0;n<30 && (!error.textContent || reconnect.disabled);n++)await sleep(100);
      const offline={error:error.textContent,display:notice.style.display,text:el("connectionNoticeText").textContent,
        button:reconnect.textContent,disabled:reconnect.disabled};
      if(!offline.error.includes("服务暂不可用") || offline.display!=="flex" ||
         offline.text!=="暂未连接" || offline.button!=="连接" || offline.disabled)
        throw Error("主面板的连接提示或按钮不符："+JSON.stringify(offline));
      el("positiveField").style.minHeight="280px";
      el("positive").style.height="280px";
      await sleep(100);
      const rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};};
      const inside=(r,v)=>r.y>=v.y-1 && r.y+r.h<=v.y+v.h+1 && r.h>0;
      let v=rect(viewport);
      if(v.w>301 || v.h>349 || v.h<300 || !inside(rect(el("connectionNotice")),v))throw Error("连接错误超出小面板："+JSON.stringify({v,error:rect(error)}));
      // At some display scales the default controls already fit. Expand the queue to exercise scrolling as well.
      if(viewport.scrollHeight<=v.h+1)await click(el("queueToggle"));
      const start={viewport:v,strength:rect(el("strength")),generate:rect(action),height:viewport.scrollHeight};
      if(!(start.height>v.h+1))throw Error("展开的面板无法滚动："+JSON.stringify(start));
      await shot("compact-before");
      viewport.scrollTop=Math.max(24,start.generate.y-v.y-v.h/2);
      await sleep(250);
      const end={offset:viewport.scrollTop,strength:rect(el("strength")),generate:rect(action)};
      result.compactScroll={start,end};
      if(!(end.offset>0 && end.generate.y<start.generate.y && inside(end.strength,v) && inside(end.generate,v)))
        throw Error("滚动后强度或生成仍被遮住："+JSON.stringify(result.compactScroll));
      await shot("compact-after");
      simulateOffline=false;
      await click(reconnect);
      for(let n=0;n<30 && (notice.style.display!=="none" || reconnect.disabled);n++)await sleep(100);
      if(error.textContent || notice.style.display!=="none" || !el("connection").textContent.startsWith("已连接"))
        throw Error("点击主面板连接后未恢复在线状态");
      result.mainConnect={offlineText:offline.text,button:offline.button,connected:true};
    }
    dialog.close();await opened;opened=undefined;
    const folder=await require("uxp").storage.localFileSystem.getEntryWithUrl(config.testFolder);
    const file=await folder.createFile("生成设置.psd",{overwrite:false});
    const original=doc.id;
    const text=(id,value)=>{el(id).value=value;el(id).dispatchEvent(new Event("input",{bubbles:true}));};
    const until=async(predicate,reason)=>{
      for(let n=0;n<60;n++){if(await predicate())return;await sleep(100);}
      throw Error(reason+" · "+el("status").textContent);
    };
    const menu=async(index)=>{await click(el("mode"));await click(modeButtons()[index]);};
    const metadata=async()=>JSON.parse((await ps.action.batchPlay([{_obj:"get",
      _target:[{_property:"generatorSettings"},{_ref:"document",_id:doc.id}]}],{}))[0]
      .generatorSettings?.photoshopAIDiffusionGeneration?.json || "null");
    const rectangle=async()=>{
      const [reply]=await ps.action.batchPlay([{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],
        to:{_obj:"rectangle",top:90,left:120,bottom:280,right:360}}],{});
      if(reply._obj==="error")throw Error(reply.message);
      document.dispatchEvent(new Event("pointerenter"));
      await until(()=>el("modeMenu").children.length>3,"未识别矩形选区");
    };
    text("positive","雪后的竹林");text("negative","文字与水印");
    await menu(1);
    if(el("positive").value || el("negative").value)throw Error("编辑提示词串入普通文本");
    text("positive","把积雪换成春雨");text("negative","积雪");
    await menu(0);
    if(el("positive").value!=="雪后的竹林")throw Error("切换回来后正向提示词不符");
    await rectangle();
    await menu(el("modeMenu").children.length-1);
    const change=(id,v)=>{el(id).value=v;el(id).dispatchEvent(new Event("change",{bubbles:true}));};
    change("fillMethod","border");change("contextMethod","entire_image");
    await until(async()=>{
      const s=await metadata();
      return s?.root[1]==="文字与水印" && s.edit[1]==="积雪" && s.state.mode==="custom" &&
        s.state.fill==="border" && s.state.context==="entire_image";
    },"未保存生成及重绘设置");
    await doc.saveAs.psd(file);await doc.closeWithoutSaving();doc=undefined;
    doc=await ps.app.createDocument({width:64,height:64,fill:"white",name:"文档隔离测试"});
    document.dispatchEvent(new Event("pointerenter"));
    await until(()=>el("positive").value==="" && el("negative").value==="","新文档继承了提示词");
    await doc.closeWithoutSaving();doc=undefined;
    doc=await ps.app.open(file);document.dispatchEvent(new Event("pointerenter"));
    await until(()=>el("positive").value==="雪后的竹林","重开文档后普通提示词未恢复");
    await rectangle();
    const restored={documentChanged:doc.id!==original,root:[el("positive").value,el("negative").value],
      fill:el("fillMethod").value,context:el("contextMethod").value,custom:el("customInpaint").style.display};
    const edit=modeButton("edit");
    if(!edit || edit.disabled)throw Error("编辑模式不可用");
    await click(el("mode"));await click(edit);
    restored.edit=[el("positive").value,el("negative").value];
    if(!restored.documentChanged || restored.root[1]!=="文字与水印" || restored.edit.join()!=="把积雪换成春雨,积雪" ||
       restored.fill!=="border" || restored.context!=="entire_image" || restored.custom!=="flex")
      throw Error("重开 PSD 后生成设置不符："+JSON.stringify(restored));
    result.reopenedGeneration=restored;
  }
  if(config.scene==="history"){
    const history=el("history"),controlsViewport=el("panelScroll");
    const spacer=document.createElement("div");
    spacer.style.flex="0 0 100%";spacer.style.height="1000px";
    const controlsTop=controlsViewport.scrollTop;
    const previousTop=history.scrollTop;
    history.appendChild(spacer);await sleep(100);
    history.scrollTop=history.scrollHeight-history.clientHeight;
    await sleep(100);
    if(history.scrollTop<50 || Math.abs(history.scrollHeight-history.clientHeight-history.scrollTop)>2 || controlsViewport.scrollTop!==controlsTop)
      throw Error("历史滚动区没有独立滚动："+JSON.stringify([history.scrollHeight,history.clientHeight,history.scrollTop]));
    spacer.remove();history.scrollTop=previousTop;
    result.historyScrolling={independent:true};
    dialog.close();await opened;opened=undefined;
    const folder=await require("uxp").storage.localFileSystem.getEntryWithUrl(config.testFolder);
    const testFile=await folder.createFile("历史导出.psd",{overwrite:false});
    const savedSlots=async()=>{const [data]=await ps.action.batchPlay([{_obj:"get",_target:[{_property:"generatorSettings"},{_ref:"document",_id:doc.id}]}],{});
      return JSON.parse(data.generatorSettings?.photoshopAIDiffusionHistory?.json || '{"slots":[]}').slots;};
    for(let n=0;n<40 && (await savedSlots()).length!==2;n++)await sleep(100);
    if((await savedSlots()).length!==2)throw Error("PSD 缺少生成历史图像："+status.textContent);
    await doc.saveAs.psd(testFile);
    const names=async()=>(await folder.getEntries()).filter(f=>f.name.startsWith("历史导出-generated-")).map(f=>f.name).sort();
    for(let i=0;i<2;i++){
      await click(el("history").querySelector(".historySelected").querySelector(".historyContext").children[0]);
      const save=el("historyMenu").querySelector('[data-history-command="save"]');
      if(save.disabled)throw Error("保存 PSD 后仍无法导出图片");
      await click(save);
      for(let n=0;n<60 && (await names()).length<=i && !status.textContent;n++)await sleep(100);
      if((await names()).length!==i+1)throw Error("导出未完成："+status.textContent);
    }
    result.savedImages=await names();
    if(!result.savedImages.some(n=>n.endsWith("-1.png")))throw Error("重名图片未分别另存");
    const original=doc.id;
    await doc.closeWithoutSaving();doc=undefined;reviewIds.length=0;
    doc=await ps.app.open(testFile);
    document.dispatchEvent(new Event("pointerenter"));
    for(let n=0;n<50 && (el("history").querySelectorAll(".historyThumb").length!==2 || el("history").querySelector(".historySelected"));n++)await sleep(100);
    const thumbs=el("history").querySelectorAll(".historyThumb");
    if(doc.id===original || thumbs.length!==2 || el("history").querySelector(".historySelected"))throw Error("重新打开后未恢复两项历史："+status.textContent);
    if(Array.from(doc.layers).some(l=>l.name.startsWith("[预览]")))throw Error("重开 PSD 后仍有临时预览图层");
    await click(el("workspace"));await click(el("chooseUpscale"));
    if(el("workspace").value!=="upscale")throw Error("没有切换到放大工作区");
    simulateOffline=true;
    await click(el("connect"));
    const latestHistory=thumbs[0].children[0];
    await click(latestHistory);
    const previewLayer=()=>Array.from(doc.layers).find(l=>l.name.startsWith("[预览]"));
    if(!status.textContent.includes("再预览文档中的生成历史") || previewLayer())
      throw Error("重开 PSD 后离线预览缺少连接提示："+status.textContent);
    simulateOffline=false;
    await click(el("mainConnect"));
    for(let n=0;n<60 && !previewLayer()?.allLocked;n++)await sleep(100);
    if(!previewLayer()?.allLocked || hasBottomPreview())
      throw Error("重连后放大工作区未恢复画布预览，或显示了额外的预览区域："+status.textContent);
    const adapter=bundled("./host.js"), {frame}=await adapter.frameBounds(ps);
    const {pixels}=await adapter.readHostPixels(ps,frame,{left:0,top:0,right:512,bottom:512},previewLayer().id);
    const at=4*(256*512+256);
    const center=Array.from(pixels.slice(at,at+3));
    result.reopenedPreview={workspace:"upscale",afterReconnect:true,center};
    await sleep(350);
    await click(latestHistory);
    for(let n=0;n<40 && previewLayer();n++)await sleep(100);
    if(previewLayer() || el("history").querySelector(".historySelected"))throw Error("重开后再次点击不能关闭画布预览");
    result.reopenedPreview.toggleOff=true;
    await sleep(350);
    await click(latestHistory);
    const layers=Array.from(doc.layers).filter(l=>!l.name.startsWith("[预览]")).length;
    const chosen=el("history").querySelector(".historySelected");
    if(!chosen)throw Error("重开后点击缩略图未选中："+status.textContent);
    await click(chosen.querySelector(".historyApply").children[0]);
    for(let n=0;n<80 && (!doc.layers.length || doc.layers.length===layers || !(await savedSlots())[1]?.rows[0]?.used);n++)await sleep(100);
    const stored=await savedSlots(), applied=doc.activeLayers[0];
    if(doc.layers.length!==layers+1 || !stored[1]?.rows[0]?.used)throw Error("重开 PSD 后历史应用失败："+status.textContent);
    const raw=await adapter.readHostPixels(ps,frame,{left:0,top:0,right:512,bottom:512},applied.id);
    {const {pixels:data,components:channels}=raw;
      if(data.length!==512*512*4 || channels!==4)throw Error("恢复图层的尺寸或透明通道不正确");
      const at=4*(256*512+256);
      result.reopenedHistory={newDocumentId:doc.id!==original,thumbnails:thumbs.length,seeds:stored.map(s=>s.rows[0].seed),
      used:stored[1].rows[0].used,layer:applied.name,center:Array.from(data.slice(at,at+3)),cornerAlpha:data[data.length-1]};}
    if(result.reopenedHistory.cornerAlpha!==0 || result.reopenedHistory.seeds.join(",")!=="42,43")throw Error("文档种子未保留");
  }
  if(config.scene==="graph" && factories["graph-document.js"]){
    // Photoshop document save/close must run outside the script's modal UI.
    dialog.close(); await opened; opened=undefined;
    const checkpoint=step=>require("fs").writeFileSync(config.ready,JSON.stringify({step}),"utf8");
    checkpoint("编辑参数");
    const field=name=>Array.from(el("graphParams").querySelectorAll("[data-graph-param]")).find(p=>p.getAttribute("aria-label")===name);
    const set=(p,value)=>{p.value=value;p.dispatchEvent(new Event("input",{bubbles:true}));};
    const getMetadata=async()=> (await ps.action.batchPlay([{_obj:"get",
      _target:[{_property:"generatorSettings"},{_ref:"document",_id:doc.id}]}],{}))[0].generatorSettings;
    const original=doc.id;
    const [other]=await ps.action.batchPlay([{_obj:"set",_target:[{_property:"generatorSettings"},{_ref:"document",_id:doc.id}],
      property:"graphReviewOther",to:{_obj:"null",json:"保留"}}],{});
    if(other._obj==="error")throw Error(other.message);
    set(field("Prompt"),"雨后的上海");set(field("Steps"),"17");
    await click(el("mode"));await click(el("graphModeMenu").children[2]);
    const split=el("graphSplitter"), move=new Event("keydown",{bubbles:true});
    const initialHeight=parseInt(el("graphParams").style.height);
    Object.defineProperty(move,"key",{value:"ArrowDown"});split.dispatchEvent(move);
    const height=parseInt(el("graphParams").style.height);
    if(height===initialHeight || !Number.isFinite(height))throw Error("参数区域高度未改变");
    let saved;
    for(let n=0;n<50;n++){
      const m=await getMetadata();
      if(m.photoshopAIDiffusion)saved=JSON.parse(m.photoshopAIDiffusion.json);
      if(saved?.height===height && saved?.mode==="animation")break;
      await sleep(100);
    }
    if(saved?.height!==height || saved?.mode!=="animation" || !saved.graph)throw Error("图或参数未写入 PSD");
    checkpoint("保存 PSD");
    const folder=await require("uxp").storage.localFileSystem.getEntryWithUrl(config.testFolder);
    const file=await folder.createFile("参数恢复.psd",{overwrite:false});
    await doc.saveAs.psd(file);
    checkpoint("关闭 PSD");
    await doc.closeWithoutSaving(); doc=undefined;
    externalWorkflow=false;doc=await ps.app.open(file);
    checkpoint("重开 PSD");
    document.dispatchEvent(new Event("pointerenter"));
    for(let n=0;n<50 && !result.embeddedGraph;n++)await sleep(100);
    const m=await getMetadata();
    result.reopened={newDocumentId:doc.id!==original,prompt:field("Prompt")?.value,steps:Number(field("Steps")?.value),
      mode:el("generateLabel").textContent,height:el("graphParams").style.height,other:m.graphReviewOther?.json,
      selection:el("workflow").children[0]?.textContent};
    const r=result.reopened;
    if(!result.embeddedGraph || !r.newDocumentId || r.prompt!=="雨后的上海" || r.steps!==17 || r.height!==height+"px" ||
       r.mode!=="生成动画" || r.other!=="保留" || !r.selection?.includes("Embedded Workflow"))
      throw Error("重开 PSD 后界面不符："+JSON.stringify(r));
  }
  result.passed=true;
} catch(e) {result.error=String(e);result.stack=String(e.stack || "");}
finally {
  try {
    if (settingsOpened) {settings.close(); await settingsOpened; settings.remove();}
    if (opened) {dialog.close(); await opened;}
    if (dialog) dialog.remove();
    if (css) css.remove();
    if (doc) await doc.closeWithoutSaving();
  } catch(e) {result.passed=false;result.error=String(e);}
  require("fs").writeFileSync(config.result,JSON.stringify(result),"utf8");
}
