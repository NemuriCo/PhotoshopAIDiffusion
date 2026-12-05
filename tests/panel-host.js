// Run the packaged entry point in a Photoshop UXP script dialog using a disposable blank document.
const ps = require("photoshop");
const result = {host:require("uxp").host.version,version:config.version,archive:config.archive,requests:[],passed:false};
const sleep = ms => new Promise(ok=>setTimeout(ok,ms));
const el = id => document.getElementById(id);
const readBridge = (url, options={}) => {
  const route = (options.method || "GET") + " " + url;
  if (!["GET http://127.0.0.1:7823/health","POST http://127.0.0.1:7823/connect",
        "GET http://127.0.0.1:7823/jobs"].includes(route)) throw Error("Unexpected panel request: "+route);
  result.requests.push(route);
  return Promise.resolve({ok:true,json:async()=>config.catalogResponses[route]});
};
function bundled(name) {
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
  doc=await ps.app.createDocument({width:512,height:512,resolution:72,fill:"white",name:"面板尺寸测试"});
  css=document.createElement("style");
  css.textContent=config.css;
  document.body.appendChild(css);
  dialog=document.createElement("dialog");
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
  for (const img of dialog.querySelectorAll("img")) {
    const asset=config.icons[img.getAttribute("src")];
    if (asset) img.setAttribute("src",asset);
  }
  await sleep(200);
  result.rects={};
  for (const id of ["workspace","style","settingsToggle","positive","strength","strengthValue","addControl","addRegion","generate","mode","queueToggle","progress"]) {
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
