// Run the packaged entry point in a Photoshop UXP script dialog using a disposable blank document.
const ps = require("photoshop");
const result = {host:require("uxp").host.version,version:config.version,archive:config.archive,requests:[],passed:false};
const sleep = ms => new Promise(ok=>setTimeout(ok,ms));
const el = id => document.getElementById(id);
let externalWorkflow=true;
const reviewIds=[];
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
  if(historyScene){
    if(options.method==="POST" && (url.includes("/jobs/history-1/history-image?") || url.includes("/history/pixels?"))){
      const path=url.slice("http://127.0.0.1:7823".length);
      result.requests.push("本地像素验收 "+path);
      return renderExport(path,options.body);
    }
    const sample=reviewHistoryResponse(url.slice("http://127.0.0.1:7823".length),options.method || "GET",config.historyFixture,options.body,reviewIds);
    if(sample){result.requests.push("本地样例 "+route);return Promise.resolve(sample);}
  }
  if (!Object.prototype.hasOwnProperty.call(config.catalogResponses,route)) throw Error("Unexpected panel request: "+route);
  result.requests.push(route);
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
let doc,dialog,opened,css;
try {
  doc=await ps.app.createDocument({width:512,height:512,resolution:72,fill:config.scene==="frame"?"transparent":"white",name:"面板尺寸测试"});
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
  if (config.scene!=="generation") dialog.style.height=config.scene.startsWith("control-values")?"620px":config.regionScene?"520px":"400px";
  dialog.innerHTML=config.html;
  document.body.appendChild(dialog);
  opened=dialog.uxpShowModal({title:config.title,size:{width:(config.panelWidth || 360)+62,height:config.scene.startsWith("control-values")?620:config.regionScene?520:400}});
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
  await click(style);
  result.open=style.getAttribute("aria-expanded");
  const item=Array.from(el("styleMenu").children).find(i=>i.getAttribute("data-style-id")==="built-in/digital-artwork-xl.json");
  if (!item) throw Error("原版风格未出现在宿主列表中");
  await click(item);
  result.selected=style.getAttribute("data-selected-style");
  await click(el("generateStrengthDown"));
  result.strength=Number(el("strengthNumber").value);
  if (result.selected!=="built-in/digital-artwork-xl.json" || result.strength>=100 || result.strength<1)
    throw Error("宿主风格或强度点击未生效");
  el("strengthNumber").value="100";
  el("strengthNumber").dispatchEvent(new Event("change",{bubbles:true}));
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
    const from=Array.from(box.querySelectorAll("button")).find(b=>b.title==="Generate segmentation control layer from current regions");
    if(!from || from.disabled || menus()[2].value!==String(doc.activeLayers[0].id))throw Error("区域分割控制层的按钮或作用范围不符");
    const rect=node=>{const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round);};
    result.regionUI={prompt:el("regionalPositive").value,mode:menus()[0].value,scope:menus()[2].value,
      button:from.title,fromRegionsInDetails:!!box.querySelector(".controlAdvanced .controlActionText"),advancedOpened:expanded()==="true"};
    await click(more());
    result.regionUI.collapsed=expanded()==="false" && !box.querySelector(".controlAdvanced");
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
      await click(el("mode"));menuLabels=Array.from(el("modeMenu").children,b=>b.textContent);
      await click(el("modeMenu").children[1]);
      if(el("customInpaint").style.display!=="flex")throw Error("当前区域自定义设置未显示");
      await click(el("mode"));await click(el("modeMenu").children[0]);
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
    if(header[3]!==33 || editor[3]!==44 || previews.length!==2 || previews.some(r=>r[3]!==35))
      throw Error("区域编辑器或摘要行高度与原版不符："+JSON.stringify({header,editor,previews}));
    const thumbs=Array.from(area.querySelectorAll("[data-thumbnail-layer]"));
    if(thumbs.length!==2 || thumbs.some(img=>img.className!=="regionThumbnail"))
      throw Error("图层缩略图缺失："+JSON.stringify(thumbs.map(img=>[img.getAttribute("src"),img.title])));
    const thumbnails=Object.fromEntries(thumbs.map(img=>[Number(img.getAttribute("data-thumbnail-layer"))===river.id?"流水":"石桥",rect(img)]));
    result.regionEditor={thumbnails,header,editor,previews,active:shown?edit.value:root.value,choices,selectedLayer:doc.activeLayers[0].id,scopedControls:true};
  }
  if(historyScene){
    const history=el("history"),fixture=config.historyFixture;
    el("positive").value=fixture.metadata.prompt;el("negative").value=fixture.metadata.negative_prompt;
    for(let i=0;i<2;i++){
      await click(action);
      for(let n=0;n<40 && history.querySelectorAll(".historyThumb").length<=i;n++)await sleep(100);
    }
    result.thumbnails=history.querySelectorAll(".historyThumb").length;
    for(let n=0;n<30 && !history.querySelector(".historyThumb")?.getBoundingClientRect().width;n++)await sleep(100);
    const origin=history.getBoundingClientRect();
    result.historyGeometry=Array.from(history.querySelectorAll(".historyHeader,.historyThumb"),node=>{
      const r=node.getBoundingClientRect();
      return [r.left-origin.left,r.top-origin.top,r.width,r.height].map(Math.round);
    });
    result.header=history.querySelector(".historyHeader")?.textContent;
    if(result.thumbnails!==2 || result.header!==fixture.header)throw Error("历史记录不符："+status.textContent);
    const menu=el("historyMenu");
    const selected=history.querySelector(".historySelected");
    if(!selected)throw Error("宿主未标记选中项："+status.textContent);
    const context=selected.querySelector(".historyContext");
    if(!context)throw Error("缩略图缺少菜单按钮："+selected.style.width+" / "+status.textContent);
    await click(context.children[0]);
    result.historyActions=Array.from(menu.querySelectorAll("button"),b=>[b.textContent,!b.disabled]);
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
  if(config.scene.startsWith("control-values")){
    await sleep(200);
    const box=el("conditioning"), rr=node=>{const b=node.getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(Math.round);};
    result.regionUI.range=rr(box.querySelector(".intervalTrack"));
    if(result.regionUI.range[2]<40)throw Error("范围滑块没有可见宽度");
    for(const img of box.querySelector(".controlBar").querySelectorAll("img")){
      result.regionUI.icons[img.getAttribute("src").split("/").pop()]=rr(img);
    }
  }
  for (const img of dialog.querySelectorAll("img")) {
    const asset=config.icons[img.getAttribute("src")];
    if (asset) img.setAttribute("src",asset);
  }
  await sleep(200);
  result.rects={};
  const controls=["workspace","generate","queueToggle","progress"];
  if(config.scene==="graph") controls.push("workflow","importWorkflow","saveWorkflow","deleteWorkflow","openComfy","graphSettings","graphParams","mode");
  else {
    controls.push("style","settingsToggle","positive","strength","strengthValue","addControl");
    controls.push(...(["animation","frame"].includes(config.scene)?["animationQuality","batchModeLabel","frameModeLabel"]:["addRegion","mode"]));
  }
  if(historyScene)controls.push("history");
  if(config.scene==="history-menu")controls.push("historyMenu");
  if (config.scene==="frame") controls.push("animationTarget");
  for (const id of controls) {
    const r=el(id).getBoundingClientRect();
    if (!(r.width>0 && r.height>0)) throw Error("控件不可见："+id);
    result.rects[id]=[r.x,r.y,r.width,r.height];
  }
  require("fs").writeFileSync(config.ready,JSON.stringify(result.rects),"utf8");
  await sleep(2500);
  if(config.scene==="generation" && bundled("./generation.js").generationSettings){
    dialog.close();await opened;opened=undefined;
    const folder=await require("uxp").storage.localFileSystem.getEntryWithUrl(config.testFolder);
    const file=await folder.createFile("生成设置.psd",{overwrite:false});
    const original=doc.id;
    const text=(id,value)=>{el(id).value=value;el(id).dispatchEvent(new Event("input",{bubbles:true}));};
    const until=async(predicate,reason)=>{
      for(let n=0;n<60;n++){if(await predicate())return;await sleep(100);}
      throw Error(reason+" · "+el("status").textContent);
    };
    const menu=async(index)=>{await click(el("mode"));await click(el("modeMenu").children[index]);};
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
    const edit=Array.from(el("modeMenu").children).find(b=>b.children[0]?.getAttribute("src")==="assets/edit-dark.png");
    if(!edit || edit.disabled)throw Error("编辑模式不可用");
    await click(el("mode"));await click(edit);
    restored.edit=[el("positive").value,el("negative").value];
    if(!restored.documentChanged || restored.root[1]!=="文字与水印" || restored.edit.join()!=="把积雪换成春雨,积雪" ||
       restored.fill!=="border" || restored.context!=="entire_image" || restored.custom!=="flex")
      throw Error("重开 PSD 后生成设置不符："+JSON.stringify(restored));
    result.reopenedGeneration=restored;
  }
  if(config.scene==="history"){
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
    await click(thumbs[1].children[0]);
    const layers=doc.layers.length;
    const chosen=el("history").querySelector(".historySelected");
    if(!chosen)throw Error("重开后点击缩略图未选中："+status.textContent);
    await click(chosen.querySelector(".historyApply").children[0]);
    for(let n=0;n<80 && (!doc.layers.length || doc.layers.length===layers || !(await savedSlots())[1]?.rows[0]?.used);n++)await sleep(100);
    const stored=await savedSlots(), applied=doc.activeLayers[0];
    if(doc.layers.length!==layers+1 || !stored[1]?.rows[0]?.used)throw Error("重开 PSD 后历史应用失败："+status.textContent);
    const imaging=bundled("./host.js").imagingAPI(ps);
    const raw=await imaging.getPixels({documentID:doc.id,layerID:applied.id,sourceBounds:{left:0,top:0,right:512,bottom:512},
      colorSpace:"RGB",colorProfile:"sRGB IEC61966-2.1",componentSize:8,applyAlpha:false});
    try{const data=await raw.imageData.getData({chunky:true}),channels=raw.imageData.components;
      if(raw.imageData.width!==512 || raw.imageData.height!==512 || channels!==4)throw Error("恢复图层的尺寸或透明通道不正确");
      const at=4*(256*512+256);
      result.reopenedHistory={newDocumentId:doc.id!==original,thumbnails:thumbs.length,seeds:stored.map(s=>s.rows[0].seed),
      used:stored[1].rows[0].used,layer:applied.name,center:Array.from(data.slice(at,at+3)),cornerAlpha:data[data.length-1]};}
    finally{raw.imageData.dispose();}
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
    if (opened) {dialog.close(); await opened;}
    if (dialog) dialog.remove();
    if (css) css.remove();
    if (doc) await doc.closeWithoutSaving();
  } catch(e) {result.passed=false;result.error=String(e);}
  require("fs").writeFileSync(config.result,JSON.stringify(result),"utf8");
}
