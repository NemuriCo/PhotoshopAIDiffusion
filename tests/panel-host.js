// Run the packaged entry point in a Photoshop UXP script dialog using a disposable blank document.
const ps = require("photoshop");
const result = {host:require("uxp").host.version,version:config.version,archive:config.archive,requests:[],passed:false};
const sleep = ms => new Promise(ok=>setTimeout(ok,ms));
const el = id => document.getElementById(id);
const readBridge = (url, options={}) => {
  const route = (options.method || "GET") + " " + url;
  if (!Object.prototype.hasOwnProperty.call(config.catalogResponses,route)) throw Error("Unexpected panel request: "+route);
  result.requests.push(route);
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
