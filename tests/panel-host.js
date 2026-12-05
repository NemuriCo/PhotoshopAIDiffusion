// Run the packaged entry point in a Photoshop UXP script dialog using a disposable blank document.
const ps = require("photoshop");
const result = {host:require("uxp").host.version,version:config.version,archive:config.archive,requests:[],passed:false};
const sleep = ms => new Promise(ok=>setTimeout(ok,ms));
const el = id => document.getElementById(id);
let externalWorkflow=true;
const readBridge = (url, options={}) => {
  const route = (options.method || "GET") + " " + url;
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
  if (name==="uxp" && config.exchangeUrl) {
    const uxp=require(name), fs=uxp.storage.localFileSystem;
    return {host:uxp.host,storage:{formats:uxp.storage.formats,localFileSystem:{getFolder:()=>fs.getEntryWithUrl(config.exchangeUrl)}}};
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
  if (config.scene==="frame") doc.activeLayers[0].name="Background";
  css=document.createElement("style");
  css.textContent=config.css;
  document.body.appendChild(css);
  dialog=document.createElement("dialog");
  if (config.scene!=="generation") dialog.style.height="400px";
  dialog.innerHTML=config.html;
  document.body.appendChild(dialog);
  opened=dialog.uxpShowModal({title:config.title,size:{width:422,height:400}});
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
    controls.push(...(config.scene!=="generation"?["animationQuality","batchModeLabel","frameModeLabel"]:["addRegion","mode"]));
  }
  if (config.scene==="frame") controls.push("animationTarget");
  for (const id of controls) {
    const r=el(id).getBoundingClientRect();
    if (!(r.width>0 && r.height>0)) throw Error("控件不可见："+id);
    result.rects[id]=[r.x,r.y,r.width,r.height];
  }
  require("fs").writeFileSync(config.ready,JSON.stringify(result.rects),"utf8");
  await sleep(2500);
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
