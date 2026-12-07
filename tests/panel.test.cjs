const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { setTimeout: wait } = require("node:timers/promises");

// Event and HTTP contract tests on the built panel. Photoshop rendering is a separate check.
class Element {
  constructor(tag) { this.tag = tag; this.handlers = {}; this.style = {}; this.children = []; this.value = ""; this.scrollTop=0; this.scrollLeft=0; }
  set innerHTML(value) { assert.equal(value, ""); for (const child of this.children) child.parentElement=undefined; this.children = []; this.value = ""; }
  appendChild(child) {
    if(child.parentElement?.children) child.parentElement.children=child.parentElement.children.filter(item=>item!==child);
    child.parentElement=this;
    this.children.push(child);
  }
  remove() {
    if(this.parentElement) this.parentElement.children=this.parentElement.children.filter(child=>child!==this);
    this.parentElement=undefined;
  }
  addEventListener(event, fn) {
    const previous=this.handlers[event];
    this.handlers[event]=previous ? (...args)=>{const result=previous(...args);return fn(...args) ?? result;} : fn;
  }
  dispatchEvent(event) { return this.handlers[event.type]?.(event); }
  setAttribute(key, value) { this[key] = value; }
  getAttribute(key) { return this[key]; }
  removeAttribute(key) { delete this[key]; }
  get classList() { return {contains: name => (this.className || "").split(" ").includes(name)}; }
  get tagName() { return this.tag?.toUpperCase(); }
  querySelectorAll(selector) {
    const tags=selector.split(",").map(tag=>tag.trim());
    return this.children.flatMap(child=>[...(tags.some(tag=>tag.startsWith(".") ? child.classList.contains(tag.slice(1)) : child.tag===tag)
      ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  contains(element) { return this===element || this.children.some(child=>child.contains(element)); }
  getBoundingClientRect() { return {top:0,left:0,bottom:0,right:0,width:0,height:0}; }
  focus() {}
}
function panelButtons(document, timers = {}) {
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/panel-button.js", "utf8"), {document, exports, Event, ...timers});
  return exports;
}
function panelPopups(document,buttons=panelButtons(document),schedule=setTimeout) {
  const exports={};
  runInNewContext(readFileSync("dist/plugin/popup-menu.js","utf8"),{document,exports,require:()=>buttons,setTimeout:schedule});
  return exports;
}
test("panel menus float above editors and close without shifting their original row", () => {
  const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
  const surface=new Element(),scroll=new Element(),row=new Element(),input=new Element("textarea");
  const outside=new Element("select"),trigger=new Element(),menu=new Element(),secondTrigger=new Element(),secondMenu=new Element();
  surface.appendChild(scroll);scroll.appendChild(row);scroll.appendChild(input);scroll.appendChild(outside);
  for (const child of [trigger,menu,secondTrigger,secondMenu]) row.appendChild(child);
  surface.getBoundingClientRect=()=>rect(0,0,300,230);
  trigger.getBoundingClientRect=()=>rect(12,190,29,26);
  secondTrigger.getBoundingClientRect=()=>rect(164,16,28,24);
  menu.getBoundingClientRect=()=>rect(0,0,142,79);
  input.getBoundingClientRect=()=>rect(5,70,288,110);
  input.value="a visible prompt";
  outside.getBoundingClientRect=()=>rect(162,110,100,24);
  let focused="",selected="";
  trigger.focus=()=>focused="trigger";
  const document=Object.assign(new Element(),{body:surface,
    createElement:tag=>new Element(tag),getElementById:id=>({panelLayout:surface,panelScroll:scroll})[id]});
  const {PopupMenu,popupItem}=panelPopups(document);
  new PopupMenu(trigger,menu,{minWidth:142});
  new PopupMenu(secondTrigger,secondMenu,{minWidth:142});
  const choice=popupItem("实时","workspace-live",true,()=>selected="实时");
  choice.focus=()=>focused="choice";
  menu.appendChild(choice);
  trigger.handlers.keydown({key:"ArrowDown",target:trigger,preventDefault(){}});
  assert.equal(menu.parentElement,surface);
  assert.deepEqual(row.children,[trigger,secondTrigger]);
  assert.equal(menu.style.visibility,"");
  assert.equal(menu.style.top,"161px");
  assert.equal(menu.style.width,"142px");
  assert.equal(input["data-popup-covered"],"true");
  assert.equal(surface.querySelectorAll(".popupEditorMirror")[0].children[0].textContent,"a visible prompt");
  assert.equal(outside["data-popup-covered"],undefined);
  assert.equal(focused,"choice");
  assert.equal(choice.children[0].src,"assets/workspace-live-dark.png");
  choice.handlers.click();
  assert.equal(selected,"实时");
  menu.handlers.keydown({key:"Escape",target:choice,preventDefault(){}});
  assert.equal(input["data-popup-covered"],undefined);
  assert.equal(surface.querySelectorAll(".popupEditorMirror").length,0);
  assert.equal(menu.parentElement,surface);
  assert.equal(focused,"trigger");
  trigger.handlers.click();
  document.handlers.pointerdown({target:secondTrigger});
  assert.equal(trigger["aria-expanded"],"true");
  secondTrigger.handlers.click();
  assert.equal(trigger["aria-expanded"],"false");
  assert.equal(secondTrigger["aria-expanded"],"true");
  assert.equal(secondMenu.style.visibility,"");
  scroll.handlers.scroll();
  assert.equal(secondTrigger["aria-expanded"],"true");
  scroll.scrollTop=42;
  scroll.handlers.scroll();
  assert.equal(secondTrigger["aria-expanded"],"true");
  document.handlers.pointerdown({target:outside});
  assert.equal(secondTrigger["aria-expanded"],"false");
});

test("popup ignores hidden editors even when Photoshop reports stale editor bounds", () => {
  const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
  const surface=new Element(),trigger=new Element(),menu=new Element();
  const prompts=new Element(),regional=new Element("textarea"),positive=new Element("textarea");
  const negativeField=new Element(),negative=new Element("textarea");
  for (const child of [trigger,menu,prompts]) surface.appendChild(child);
  for (const child of [positive,regional,negativeField]) prompts.appendChild(child);
  negativeField.appendChild(negative);
  surface.getBoundingClientRect=()=>rect(0,0,300,250);
  trigger.getBoundingClientRect=()=>rect(7,6,29,26);
  for (const field of [regional,negative,positive]) field.getBoundingClientRect=()=>rect(7,38,280,100);
  positive.value="actively displayed prompt";
  regional.value="hidden region prompt";
  negative.value="hidden negative prompt";
  regional.style.display="none";
  let hideNegative=true;
  const document=Object.assign(new Element(),{body:surface,createElement:tag=>new Element(tag),
    getElementById:id=>id==="panelLayout"?surface:undefined,defaultView:{addEventListener(){},getComputedStyle(node){
      return {display:node===negativeField && hideNegative ? "none" : node.style.display,
        visibility:node.getAttribute("data-popup-covered")==="true" ? "hidden" : node.style.visibility};
    }}});
  const {PopupMenu,popupItem,refreshPanelPopup}=panelPopups(document);
  new PopupMenu(trigger,menu,{minWidth:142});
  menu.appendChild(popupItem("放大",undefined,true,()=>{}));
  const mirrors=()=>surface.querySelectorAll(".popupEditorMirror").map(m=>m.children[0].textContent);
  prompts.style.display="none";
  trigger.handlers.click();
  assert.equal(trigger["aria-expanded"],"true");
  assert.deepEqual(mirrors(),[]);
  assert.equal(positive["data-popup-covered"],undefined);
  prompts.style.display="block";
  refreshPanelPopup();
  assert.deepEqual(mirrors(),[positive.value]);
  refreshPanelPopup();
  assert.deepEqual(mirrors(),[positive.value]);
  hideNegative=false;
  refreshPanelPopup();
  assert.deepEqual(mirrors(),[positive.value,negative.value]);
  prompts.style.display="none";
  refreshPanelPopup();
  assert.deepEqual(mirrors(),[]);
  assert.equal(negative["data-popup-covered"],undefined);
});

test("all control options fit without scrolling and first open waits for host layout", () => {
  const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
  const surface=new Element(),trigger=new Element(),menu=new Element();
  surface.appendChild(trigger);surface.appendChild(menu);
  let height=500, ready=false;
  surface.getBoundingClientRect=()=>rect(0,0,240,height);
  trigger.getBoundingClientRect=()=>rect(14,68,ready?98:0,24);
  const document=Object.assign(new Element(),{body:surface,createElement:tag=>new Element(tag),
    getElementById:id=>id==="panelLayout"?surface:undefined});
  const frames=[], nextFrame=()=>frames.shift()();
  const {PopupMenu,popupItem}=panelPopups(document,undefined,fn=>frames.push(fn));
  new PopupMenu(trigger,menu,{minWidth:180,showAll:true});
  const labels=Array.from({length:15},(_,i)=>"Mode "+i);
  for (const label of labels) menu.appendChild(popupItem(label,"control-reference",false,()=>{}));
  const options=()=>menu.querySelectorAll(".popupItem").map(item=>item["aria-label"]);
  trigger.handlers.click();
  assert.equal(menu.style.visibility,"hidden");
  ready=true;
  nextFrame();
  assert.equal(menu["data-columns"],"1");
  assert.equal(menu.style.height,"392px");
  assert.equal(menu.style.maxHeight,"none");
  assert.equal(menu.style.visibility,"");
  assert.deepEqual(options(),labels);
  trigger.handlers.click();

  height=280;
  trigger.handlers.click();
  assert.equal(menu["data-columns"],"2");
  assert.equal(menu.style.height,"210px");
  assert.equal(menu.children.length,2);
  assert.deepEqual(options(),labels);
  assert.ok(parseInt(menu.style.top)+parseInt(menu.style.height)<=height-3);
});
test("preferences save only fields changed in the dialog and restore the saved value after reopen", async () => {
  const groups = new Map();
  const document = {
    createElement: tag => new Element(tag),
    getElementById(id) {
      if (!groups.has(id)) groups.set(id,new Element("div"));
      return groups.get(id);
    },
  };
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/preferences.js", "utf8"),
    {document,exports,require:()=>panelButtons(document)});
  let values = {tag_files:[], selection_feather:10, show_negative_prompt:false};
  const writes = [];
  const api = async (route,method,body) => {
    assert.equal(route,"/preferences");
    if (method === "PUT") {
      const changes = JSON.parse(body);
      writes.push(changes);
      values = {...values,...changes};
    }
    return {json:async()=>({values,defaults:{tag_files:[],selection_feather:10,show_negative_prompt:false},tags:[]})};
  };
  const prefs = new exports.PanelPreferences(api, zh=>zh, ()=>{});
  const feather = () => groups.get("diffusionPreferences").children[0].children[1];
  prefs.open();
  assert.equal(feather().disabled,true);
  assert.equal(feather().value,"");
  await prefs.load();
  assert.equal(feather().disabled,false);
  feather().value = "18";
  feather().dispatchEvent({type:"input"});
  prefs.close();
  prefs.open();
  assert.equal(feather().value,"10");
  feather().value = "19";
  feather().dispatchEvent({type:"input"});
  await prefs.save();
  prefs.close();
  prefs.open();
  assert.deepEqual(writes,[{selection_feather:19}]);
  assert.equal(feather().value,"19");
  prefs.unavailable();
  assert.equal(feather().disabled,true);
  assert.equal(feather().value,"19");
});

test("model detection renders static workload rows and copies full diagnostics", async () => {
  const reportElement = new Element("div");
  const document = {
    createElement: tag => new Element(tag),
    getElementById: id => id === "modelReport" ? reportElement : undefined,
  };
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/preferences.js", "utf8"), {document, exports});
  const common = {id:"upscaler-default-all", name:"Default Upscaler", files:["upscale_models/Default.pth"], aliases:[]};
  const report = {
    device:{name:"RTX 4070 Ti", vram:12},
    translation:{node:false, available:false},
    missingNodes:[{name:"Tooling Nodes", nodes:["ETN_Translate"]}],
    families:[
      {name:"SD XL", missing:[]},
      {name:"Anima", missing:[common,
        {id:"text_encoder-qwen_3_06b-anima", name:"Text Encoder 'qwen_3_06b' for Anima", files:[], aliases:["qwen_3_06b"]},
        {id:"checkpoint-model-anima", name:"Diffusion checkpoint 'model' for Anima", label:"Diffusion checkpoint model", files:[], aliases:[]}]},
      {name:"Illustrious", missing:[common]},
    ],
    styles:[{name:"Anima", checkpoint:null, candidates:["anima-base-v1.0.safetensors"]}],
  };
  const routes = [];
  const prefs = new exports.PanelPreferences(async route => {
    routes.push(route);
    return {json:async () => report};
  }, zh => zh, () => {});
  assert.equal(prefs.diagnosticText(), "");
  await prefs.detect();
  const text = el => el.textContent ?? el.children.map(text).join("");
  const [commonHeading, commonList, heading, list] = reportElement.children;
  assert.equal(commonHeading.textContent, "缺少通用模型（必需）：");
  assert.deepEqual(commonList.children.map(text), ["• Default Upscaler"]);
  assert.equal(heading.textContent, "检测到以下基础模型的工作负载：");
  assert.deepEqual(list.children.map(text), [
    "• SD XL: 支持",
    "• Anima: 缺失 Text Encoder qwen_3_06b, Diffusion checkpoint model",
    "• Illustrious: 找到的模型",
  ]);
  assert.equal(reportElement.querySelectorAll(".panelButton").length, 0);
  assert.doesNotMatch(text(reportElement), /RTX|ETN_Translate|safetensors/);
  const copied = prefs.diagnosticText();
  for (const value of ["RTX 4070 Ti", "ETN_Translate", "upscale_models/Default.pth", "anima-base-v1.0.safetensors"])
    assert.ok(copied.includes(value), value);

  report.families[1].missing = [];
  report.families[2].missing = [];
  await prefs.detect(true);
  assert.deepEqual(routes, ["/model-report", "/model-report?refresh=1"]);
  assert.equal(reportElement.children.length, 2);
  assert.equal(text(reportElement.children[1].children[1]), "• Anima: 支持");
});

test("panel buttons release press feedback on pointer exit and block activation while disabled", () => {
  const document = Object.assign(new Element(), {createElement: tag => new Element(tag)});
  const buttons = panelButtons(document);
  buttons.installPanelButtons();
  const button = buttons.createPanelButton();
  const label = Object.assign(new Element("span"), {parentElement: button});
  let clicks = 0;
  button.addEventListener("click", () => clicks++);
  document.handlers.pointerdown({button: 0, target: label});
  assert.equal(button.getAttribute("data-pressed"), "");
  document.handlers.pointerout({target: label, relatedTarget: button});
  assert.equal(button.getAttribute("data-pressed"), "");
  document.handlers.pointerout({target: button, relatedTarget: null});
  assert.equal(button.getAttribute("data-pressed"), undefined);
  button.disabled = true;
  document.handlers.pointerdown({button: 0, target: button});
  assert.equal(button.getAttribute("data-pressed"), undefined);
  const space = {key: " ", preventDefault() {}, stopPropagation() {}};
  button.handlers.keydown(space);
  assert.equal(clicks, 0);
  button.disabled = false;
  button.handlers.keydown(space);
  assert.equal(clicks, 1);
});
test("icon tooltips wait for a hover, fit the panel, and dismiss on exit or click", () => {
  const rect = (left, top, width, height) => ({left, top, width, height, right: left + width, bottom: top + height});
  const body = Object.assign(new Element("body"), {getBoundingClientRect: () => rect(0, 0, 240, 260)});
  const document = Object.assign(new Element(), {
    body,
    createElement: tag => Object.assign(new Element(tag), {
      remove() { body.children = body.children.filter(child => child !== this); }
    })
  });
  const timers = new Map();
  const buttons = panelButtons(document, {
    setTimeout(fn, delay) {
      assert.equal(delay, 550);
      const id = Symbol();
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  const reset = buttons.installPanelButtons();
  const button = Object.assign(buttons.createPanelButton("commandHit"), {
    parentElement: body, getBoundingClientRect: () => rect(214, 230, 24, 24)
  });
  button.setAttribute("data-tooltip", "添加区域\n为所选图层单独写提示词。");
  button.disabled = true;
  const enter = () => document.handlers.pointerover({target: button, pointerType: "mouse", buttons: 0});
  enter();
  assert.equal(body.children.length, 0);
  document.handlers.pointerout({target: button, relatedTarget: null});
  assert.equal(timers.size, 0);
  enter();
  const [timer] = timers.keys();
  const show = timers.get(timer);
  timers.delete(timer);
  show();
  const [tip] = body.children;
  assert.equal(tip.textContent, button.getAttribute("data-tooltip"));
  assert.equal(tip.style.right, "6px");
  assert.equal(tip.style.bottom, "36px");
  document.handlers.pointerdown({target: button, button: 0});
  assert.equal(body.children.length, 0);
  enter();
  reset();
  assert.equal(timers.size, 0);
});
function mountPanel(host,fetch,overrides={},storage=new Map(), timers={
  setTimeout(fn, delay) {
    const timer = setTimeout(fn, delay);
    return delay >= 30_000 ? timer.unref() : timer;
  }, clearTimeout,
}) {
  const html = readFileSync("dist/plugin/index.html", "utf8");
  const elements = Object.fromEntries([...html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)].map(([tag,id]) => {
    const element = new Element();
    for (const [, name, value] of tag.matchAll(/\b(class|aria-disabled|tabindex)="([^"]+)"/g)) {
      element.setAttribute(name === "class" ? "className" : name, value);
    }
    if (element.classList.contains("panelButton")) element.value = tag.match(/\bvalue="([^"]*)"/)?.[1];
    return [id, element];
  }));
  const document = Object.assign(new Element(), {
    body: new Element(), getElementById: id => elements[id],
    createElement(tag) {
      const element = new Element(tag);
      if (tag === "dialog") {
        element.remove = () => { document.body.children = document.body.children.filter(child => child !== element); };
        element.uxpShowModal = options => {
          element.options = options;
          return new Promise((resolve, reject) => {
            element.close = resolve;
            element.dismiss = () => reject({code: "cancel"});
          });
        };
      }
      return element;
    },
    querySelectorAll: selector => selector === ".panelButton" ? Object.values(elements).filter(item => item.classList.contains("panelButton")) : []
  });
  const settingsDialog = elements.settingsDialog;
  if (settingsDialog) settingsDialog.uxpShowModal = options => {
    settingsDialog.options = options;
    return new Promise(resolve => { settingsDialog.close = resolve; });
  };
  const styleEditor = {};
  const buttons = panelButtons(document);
  const popups = panelPopups(document,buttons);
  const preferences = {};
  runInNewContext(readFileSync("dist/plugin/preferences.js", "utf8"), {document, exports: preferences, require: () => buttons});
  runInNewContext(readFileSync("dist/plugin/style-editor.js", "utf8"), {document, exports: styleEditor, require: () => buttons});
  const upscale = {};
  runInNewContext(readFileSync("dist/plugin/upscale.js", "utf8"), {document, exports: upscale,require:()=>popups});
  const queue = {};
  runInNewContext(readFileSync("dist/plugin/queue.js", "utf8"), {document, exports: queue,require:()=>popups});
  const generation = {};
  const modules = {"./region-thumbnails.js":require("../dist/plugin/region-thumbnails.js"),"./generation.js":generation,"./queue.js": queue,
    "photoshop": host, "uxp": {host: {version: "24.7", uiLocale: "en_US"},entrypoints:{setup({panels:{diffusion}}){
      assert.equal(typeof diffusion.show,"function");
      assert.equal(typeof diffusion.hide,"function");
      assert.equal(typeof diffusion.destroy,"function");
    }}},
    "./zh-cn.json": {translations: {}}, "./manifest.json": require("../dist/plugin/manifest.json"),
    "os": {platform:()=>"win32"}, "./host.js": require("../dist/plugin/host.js"),
    "./png-host.js": {chooseExchange: () => assert.fail("PNG access requested during connection")},
    "./style-editor.js": styleEditor, "./upscale.js": upscale, "./panel-button.js": buttons, "./popup-menu.js":popups, "./preferences.js": preferences
  };
  const picker = {};
  runInNewContext(readFileSync("dist/plugin/style-picker.js","utf8"),{document,exports:picker,require:id=>modules[id]});
  modules["./style-picker.js"] = picker;
  const prompt = {};
  runInNewContext(readFileSync("dist/plugin/prompt.js","utf8"),{document,exports:prompt});
  modules["./prompt.js"] = prompt;
  Object.assign(modules,overrides);
  const animation={};
  runInNewContext(readFileSync("dist/plugin/animation.js","utf8"),{document,exports:animation,require:id=>modules[id]});
  modules["./animation.js"]=animation;
  for(const name of ["graph-document","graph","graph-host","history","history-geometry","history-document"]){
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
    require: id => modules[id], exports: {}, document, fetch, btoa, ...timers, console, navigator:overrides.navigator,
    localStorage: {getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}
  });
  return Object.assign(elements, {body: document.body});
}
const catalog = {comfy:"http://127.0.0.1:8188",recording:true,live:true,generation_modes:true,queue:true,recentStyles:["two"],recentStylesCount:4,initialStyle:{id:"one",name:"One",icon:"sd-version-xl"},
    models: ["a", "b"], loras: [], upscalers: ["real-upscaler.pth"], styles: [
    {id: "one", icon:"sd-version-xl", name: "One", sampler: "euler", scheduler: "normal", steps: 10, cfg: 4, controls:{reference:{supported:true}}},
    {id: "two", icon:"sd-version-flux-2", name: "Two", sampler: "dpmpp_2m", scheduler: "karras", steps: 20, cfg: 7, controls:{reference:{supported:true}}}
  ]};

function bridgeFolderFixture(path = "C:\\Project Fixtures") {
  return {isFolder:true, async getEntry(name) {
    assert.equal(name,"start-bridge.cmd");
    return {isFile:true,nativePath:`${path}\\${name}`};
  }};
}

const bridgeStorageFixture = () => ({localFileSystem:{async getFolder(){return bridgeFolderFixture();},
  async createPersistentToken(){return "fixture-token";}}});

test("Connect uses an explicitly selected legacy Bridge folder and restores it after reload",async()=>{
  const host={app:{version:"24.7",documents:{length:0}},action:{}};
  const requests=[], launches=[];
  let launched=false, blocked=false, rejectLaunch=false, permissionError=false, probes=0;
  const storage = new Map();
  let chosenFolder, selections=0, recovered=0;
  const folders = new Map();
  const api=async(url,init)=>{
    const path=new URL(url).pathname;
    requests.push(path);
    if(path==="/health"){
      if(permissionError)throw Error("Manifest entry not found");
      if(blocked)return {ok:false,status:403,text:async()=>"Access denied"};
      if(!launched || ++probes===1)throw Error("Network request failed");
      return {ok:true,json:async()=>({comfy:catalog.comfy})};
    }
    if(path==="/connect"){
      assert.equal(JSON.parse(init.body).server_url,"127.0.0.1:8188");
      return {ok:true,json:async()=>catalog};
    }
    if(path==="/jobs")return {ok:true,json:async()=>({ids:[]})};
    assert.fail(path);
  };
  const uxp={host:{version:"24.7"},storage:{localFileSystem:{
    async getFolder(){selections++;return chosenFolder;},
    async createPersistentToken(folder){const token=`grant-${selections}`;folders.set(token,folder);return token;},
    async getEntryForPersistentToken(token){recovered++;if (!folders.has(token)) throw Error("Token revoked");return folders.get(token);},
  }},shell:{openPath:async(path,message)=>{
    launches.push(path);
    assert.match(message,/中转服务/);
    if(rejectLaunch)return "User cancelled";
    launched=true;
    return "";
  }}};
  const overrides={uxp,"./zh-cn.json":require("../dist/plugin/zh-cn.json")};
  const el=mountPanel(host,api,overrides,storage);
  await wait(0);
  assert.deepEqual(requests,["/health"]);
  assert.equal(launches.length,0);
  assert.equal(el.connectionNoticeText.textContent,"暂未连接");
  assert.equal(el.mainConnect.textContent,"连接");
  blocked=true;
  await el.connect.handlers.click();
  assert.match(el.connectionError.textContent,/HTTP 403/);
  blocked=false;permissionError=true;
  await el.connect.handlers.click();
  assert.match(el.connectionError.textContent,/Manifest entry not found/);
  assert.equal(launches.length,0);
  assert.equal(selections,0);
  permissionError=false;rejectLaunch=true;
  chosenFolder={isFolder:true,async getEntry(){throw Error("File not found");}};
  await el.connect.handlers.click();
  assert.match(el.connectionError.textContent,/已安装 Bridge 扩展/);
  assert.equal(selections,0);
  await el.bridgeChooseFolder.handlers.click();
  assert.match(el.bridgeControlError.textContent,/找不到 start-bridge.cmd/);
  assert.equal(storage.size,0);
  chosenFolder=bridgeFolderFixture();
  await el.bridgeChooseFolder.handlers.click();
  await el.connect.handlers.click();
  assert.match(el.connectionError.textContent,/User cancelled/);
  assert.ok(!requests.includes("/connect"));
  rejectLaunch=false;
  const request=el.mainConnect.handlers.click();
  await wait(0);
  assert.equal(el.mainConnect.textContent,"正在启动…");
  assert.equal(el.mainConnect.disabled,true);
  assert.equal(el.settingsDialog.options,undefined);
  await el.connect.handlers.click();
  await request;
  assert.deepEqual(requests.slice(-5),["/health","/health","/health","/connect","/jobs"]);
  assert.deepEqual(launches,["C:\\Project Fixtures\\start-bridge.cmd","C:\\Project Fixtures\\start-bridge.cmd"]);
  assert.match(el.connection.textContent,/已连接/);
  assert.equal(el.connectionNotice.style.display,"none");
  await el.connect.handlers.click();
  assert.equal(launches.length,2);
  assert.equal(selections,2);
  assert.equal(storage.get("bridgeFolderToken"),"grant-2");

  launched=false;
  const reopened=mountPanel(host,api,overrides,storage);
  await wait(0);
  await reopened.mainConnect.handlers.click();
  assert.equal(recovered,1);
  assert.equal(selections,2);
  assert.equal(launches.at(-1),"C:\\Project Fixtures\\start-bridge.cmd");

  launched=false;
  folders.delete("grant-2");
  chosenFolder=bridgeFolderFixture("D:\\图像工具\\Bridge");
  const moved=mountPanel(host,api,overrides,storage);
  await wait(0);
  await moved.mainConnect.handlers.click();
  assert.equal(recovered,2);
  assert.equal(selections,3);
  assert.equal(launches.at(-1),"D:\\图像工具\\Bridge\\start-bridge.cmd");
  assert.equal(storage.get("bridgeFolderToken"),"grant-3");

  chosenFolder=bridgeFolderFixture("E:\\New installation");
  await moved.bridgeChooseFolder.handlers.click();
  assert.match(moved.bridgeControlError.textContent,/已选择 Bridge 文件夹/);
  assert.equal(storage.get("bridgeFolderToken"),"grant-4");
  assert.equal(launches.length,4);
});

test("A ComfyUI-managed Bridge supplies the local port and hides standalone controls", async () => {
  let online = true;
  const comfy = "http://127.0.0.1:8200";
  const api = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/health") {
      if (!online) throw Error("Connection refused");
      return {ok:true,json:async()=>({managed_by_comfy:true,comfy})};
    }
    if (path === "/connect") {
      assert.equal(JSON.parse(init.body).server_url,"127.0.0.1:8200");
      return {ok:true,json:async()=>({...catalog,comfy})};
    }
    if (path === "/jobs") return {ok:true,json:async()=>({ids:[]})};
    assert.fail(path);
  };
  const uxp = {host:{version:"24.7"},storage:bridgeStorageFixture(),
    shell:{openPath:async()=>assert.fail("The panel must not launch the managed Bridge")}};
  const host = {app:{version:"24.7",documents:{length:0}},action:{}};
  const panel = mountPanel(host,api,{uxp,"./zh-cn.json":require("../dist/plugin/zh-cn.json")});
  await wait(0);
  await panel.mainConnect.handlers.click();
  assert.equal(panel.serverUrl.value,"127.0.0.1:8200");
  assert.equal(panel.serverUrl.disabled,true);
  assert.equal(panel.bridgeRestart.disabled,true);
  assert.equal(panel.bridgeChooseFolder.style.display,"none");
  online = false;
  await panel.connect.handlers.click();
  assert.match(panel.connectionError.textContent,/已安装 Bridge 扩展/);
});

test("connection settings can start, stop and restart the Bridge separately", async () => {
  const host = {app:{version:"24.7",documents:{length:0}},action:{}};
  const requests = [];
  const priorAddress = "127.0.0.1:12345";
  const localCatalog = {...catalog, comfy:"http://" + priorAddress};
  let running = false, stopping = false, refuseStop = false, launches = 0, shutdowns = 0;
  let lostReply = "";
  const reply = data => ({ok:true,json:async()=>data});
  const api = async (url, init) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (!running) throw Error("Connection refused");
    switch (path) {
      case "/health":
        return reply({comfy:localCatalog.comfy,managed_shutdown:true,stopping});
      case "/connect":
        assert.equal(JSON.parse(init.body).server_url, priorAddress);
        return reply(localCatalog);
      case "/jobs": return reply({ids:[]});
      case "/shutdown":
        assert.equal(init.method, "POST");
        assert.equal(init.headers["X-Photoshop-AI"], "1");
        if (refuseStop) return {ok:false,status:409,text:async()=>"正在处理请求"};
        if (lostReply === "before-request") throw Error("Network request failed");
        shutdowns++;
        stopping = true;
        if (lostReply === "after-exit") {
          running = stopping = false;
          throw Error("Network request failed");
        }
        setTimeout(() => { running = stopping = false; }, 60);
        if (lostReply === "while-stopping") throw Error("Network request failed");
        return reply({stopping:true});
      default: assert.fail(path);
    }
  };
  const storage=bridgeStorageFixture();
  let launcherMoved=false;
  const folder=bridgeFolderFixture();
  const originalEntry=folder.getEntry;
  folder.getEntry=async name=>{
    if(launcherMoved)throw Error("Moved");
    return originalEntry(name);
  };
  storage.localFileSystem.getFolder=async()=>launcherMoved ? null : folder;
  const uxp = {host:{version:"24.7"},storage,shell:{openPath:async () => {
    assert.equal(running, false);
    launches++;
    running = true;
    return "";
  }}};
  const panel = mountPanel(host, api, {uxp});
  await wait(0);
  assert.equal(panel.bridgeStatus.textContent, "未运行");
  assert.equal(panel.bridgeStart.disabled, false);
  assert.equal(panel.bridgeStop.disabled, true);
  await panel.bridgeStart.handlers.click();
  assert.equal(panel.bridgeStatus.textContent, "运行中");
  assert.equal(panel.bridgeRestart.disabled, false);
  assert.equal(launches, 1);
  assert.ok(!requests.includes("/connect"));
  panel.serverUrl.value = priorAddress;
  await panel.connect.handlers.click();
  assert.match(panel.connection.textContent, /已连接/);
  launcherMoved=true;
  await panel.bridgeRestart.handlers.click();
  assert.match(panel.bridgeControlError.textContent,/已取消选择/);
  assert.equal(shutdowns,0);
  assert.equal(panel.bridgeStatus.textContent,"运行中");
  launcherMoved=false;
  panel.serverUrl.value = "127.0.0.1:23456";
  refuseStop = true;
  await panel.bridgeRestart.handlers.click();
  assert.match(panel.bridgeControlError.textContent, /HTTP 409/);
  assert.match(panel.connection.textContent, /已连接/);
  assert.equal(launches, 1);
  refuseStop = false;
  lostReply = "before-request";
  await panel.bridgeStop.handlers.click();
  assert.match(panel.bridgeControlError.textContent, /仍在运行/);
  assert.equal(panel.bridgeStatus.textContent, "运行中");
  assert.equal(shutdowns, 0);
  lostReply = "while-stopping";
  const restarting = panel.bridgeRestart.handlers.click();
  assert.equal(panel.bridgeStatus.textContent, "正在重启…");
  await restarting;
  assert.equal(shutdowns, 1);
  assert.equal(launches, 2);
  assert.match(panel.connection.textContent, /已连接.*12345/);
  assert.equal(panel.serverUrl.value, "127.0.0.1:23456");
  lostReply = "after-exit";
  await panel.bridgeStop.handlers.click();
  assert.equal(shutdowns, 2);
  assert.equal(launches, 2);
  assert.equal(panel.bridgeStatus.textContent, "未运行");
  assert.equal(panel.bridgeRestart.disabled, true);
  assert.equal(panel.bridgeStart.disabled, false);
  assert.equal(panel.connectionNotice.style.display, "flex");
  assert.equal(panel.bridgeControlError.textContent, "");
});

test("confirmed listener closure stops the panel even if UXP health requests would hang",async()=>{
  const host={app:{version:"24.7",documents:{length:0}},action:{}};
  const reply=data=>({ok:true,json:async()=>data});
  let stopped=false, probesAfterStop=0;
  const fetch=async url=>{
    const path=new URL(url).pathname;
    if(path==="/health"){
      if(stopped){probesAfterStop++;return new Promise(()=>{});}
      return reply({managed_shutdown:true});
    }
    if(path==="/connect")return reply(catalog);
    if(path==="/jobs")return reply({ids:[]});
    if(path==="/shutdown"){
      stopped=true;
      return reply({stopping:true,listener_closed:true});
    }
    assert.fail(url);
  };
  const panel=mountPanel(host,fetch);
  await wait(0);
  assert.equal(panel.bridgeStatus.textContent,"运行中");
  await panel.bridgeStop.handlers.click();
  assert.equal(panel.bridgeStatus.textContent,"未运行");
  assert.equal(panel.bridgeControlError.textContent,"");
  assert.equal(probesAfterStop,0);
});

test("starting only the Bridge enables settings in an already open dialog",async()=>{
  const host={app:{version:"24.7",documents:{length:0}},action:{}};
  const requests=[];
  let running=false;
  const reply=json=>({ok:true,json:async()=>json});
  const fetch=async url=>{
    const path=new URL(url).pathname;
    requests.push(path);
    if(!running)throw Error("Network request failed");
    if(path==="/health")return reply({bridge:"0.13.2",preferences:true,managed_shutdown:true});
    if(path==="/preferences")return reply({values:{language:"zh-cn",selection_feather:18,
      show_builtin_styles:true,tag_files:[],history_storage:20,recent_styles_count:4},defaults:{}});
    assert.fail("ComfyUI must not be needed to edit project preferences: "+path);
  };
  const uxp={host:{version:"24.7"},storage:bridgeStorageFixture(),shell:{openPath:async()=>{running=true;return "";}}};
  const panel=mountPanel(host,fetch,{uxp});
  await wait(0);
  panel.settingsToggle.handlers.click();
  panel.diffusionTab.handlers.click();
  const feather=()=>panel.diffusionPreferences.children[0].children[1];
  assert.equal(feather().disabled,true);
  assert.match(panel.preferenceStatus.textContent,/启动 Bridge/);
  assert.equal(panel.detectModels.disabled,true);
  panel.connectionTab.handlers.click();
  await panel.bridgeStart.handlers.click();
  panel.diffusionTab.handlers.click();
  assert.equal(panel.preferenceStatus.textContent,"");
  assert.equal(feather().value,"18");
  assert.equal(feather().disabled,false);
  assert.equal(panel.detectModels.disabled,false);
  assert.equal(requests.filter(path=>path==="/preferences").length,1);
  assert.equal(requests.includes("/connect"),false);
  panel.settingsDialog.close();
});

test("prompt translation shows both modes and keeps confirmation, results and copying in the panel",async()=>{
  const doc={id:38,width:32,height:32,activeLayers:[],layers:[]};
  const host={app:{version:"24.7",documents:[doc],activeDocument:doc},action:{batchPlay:async()=>[{}]},
    core:{executeAsModal:fn=>fn()}};
  const requests=[], copied=[];
  let verified=false, finish;
  const slowTranslation=new Promise(resolve=>{finish=resolve;});
  const reply=data=>({ok:true,json:async()=>data});
  const fetch=async(url,init)=>{
    switch(new URL(url).pathname){
      case "/health": return reply({comfy:catalog.comfy,preferences:true});
      case "/connect": return reply(catalog);
      case "/jobs": return reply({ids:[]});
      case "/preferences": return reply({values:{language:"zh-cn",prompt_translation:"zh",show_negative_prompt:true},defaults:{}});
      case "/translation-status": return reply({available:true,languagePack:verified?"verified":"unverified"});
      case "/translate": {
        const settings=JSON.parse(init.body);
        requests.push(settings);
        if (requests.length===2) await slowTranslation;
        verified=true;
        return reply({prompt:"Red sun.",negative:"Blur"});
      }
      default: assert.fail(url);
    }
  };
  const panel=mountPanel(host,fetch,{navigator:{clipboard:{writeText:async text=>copied.push(text)}}});
  await wait(150);
  assert.equal(panel.promptLanguage.textContent,"自动翻译");
  assert.equal(panel.promptLanguage.getAttribute("aria-pressed"),"true");
  assert.equal(panel.promptOriginal.textContent,"使用原文");
  assert.equal(panel.previewTranslation.disabled,true);
  assert.equal(panel.negativePromptHint.textContent,"描述你想避免的内容。");
  assert.equal(panel.negativePromptHint.style.display,"block");
  panel.positive.value="红色太阳";
  panel.negative.value="模糊";
  panel.positive.dispatchEvent({type:"input"});
  panel.negative.dispatchEvent({type:"input"});
  assert.equal(panel.negativePromptHint.style.display,"none");
  await panel.previewTranslation.handlers.click();
  assert.equal(panel.translationPreview.style.display,"block");
  assert.match(panel.translationStatus.textContent,/语言包/);
  assert.equal(requests.length,0);
  assert.equal(panel.continueTranslation.style.display,"block");
  assert.equal(panel.body.children.length,0);
  await panel.continueTranslation.handlers.click();
  assert.deepEqual(requests,[{language:"zh",prompt:"红色太阳",negative:"模糊",prepare:true}]);
  assert.equal(panel.translatedPositive.textContent,"Red sun.");
  assert.equal(panel.translatedNegative.textContent,"Blur");
  assert.equal(panel.previewTranslation.textContent,"收起译文");
  await panel.copyTranslation.handlers.click();
  assert.deepEqual(copied,["Red sun.\n\nBlur"]);
  assert.equal(panel.positive.value,"红色太阳");
  await panel.previewTranslation.handlers.click();
  assert.equal(panel.translationPreview.style.display,"none");
  panel.positive.value="蓝色太阳";
  panel.positive.dispatchEvent({type:"input"});
  const translating=panel.previewTranslation.handlers.click();
  await wait(0);
  assert.equal(panel.generate.disabled,false);
  panel.promptOriginal.handlers.click();
  assert.equal(panel.promptOriginal.getAttribute("aria-pressed"),"true");
  assert.equal(panel.previewTranslation.disabled,true);
  finish();
  await translating;
  assert.equal(panel.translationPreview.style.display,"none");
  assert.equal(panel.translatedPositive.textContent,"");
  panel.promptLanguage.handlers.click();
  assert.equal(panel.promptLanguage.getAttribute("aria-pressed"),"true");
  assert.equal(panel.previewTranslation.disabled,false);
  assert.equal(panel.positive.value,"蓝色太阳");
  panel.negative.value="";
  panel.negative.dispatchEvent({type:"input"});
  assert.equal(panel.negativePromptHint.style.display,"block");
});

test("a hidden panel renews Bridge activity until destroyed and reconnects after the process exits",async()=>{
  const host={app:{version:"24.7",documents:{length:0}},action:{}};
  let diffusion, heartbeat, healthy=true, probes=0, launches=0;
  const handle=Symbol("heartbeat");
  const timers={
    setTimeout(fn,delay) {
      if(delay!==30_000)return setTimeout(fn,delay);
      heartbeat=fn;
      return handle;
    },
    clearTimeout(timer) {
      if(timer===handle)heartbeat=undefined;
      else clearTimeout(timer);
    },
  };
  const uxp={host:{version:"24.7"},storage:bridgeStorageFixture(),entrypoints:{setup(config){diffusion=config.panels.diffusion;}},
    shell:{openPath:async()=>{launches++;healthy=true;return "";}}};
  const api=async url=>{
    const path=new URL(url).pathname;
    switch(path){
      case "/health":
        probes++;
        if(!healthy)throw Error("Connection refused");
        return {ok:true,json:async()=>({comfy:catalog.comfy,connected:false})};
      case "/connect":return {ok:true,json:async()=>catalog};
      case "/jobs":return {ok:true,json:async()=>({ids:[]})};
      default:assert.fail(path);
    }
  };
  const el=mountPanel(host,api,{uxp},new Map(),timers);
  await wait(0);
  assert.equal(probes,1);
  await diffusion.hide();
  await heartbeat();
  assert.equal(probes,2);
  assert.equal(el.connectionNotice.style.display,"none");
  healthy=false;
  await heartbeat();
  assert.equal(el.connectionNoticeText.textContent,"暂未连接");
  assert.equal(el.connectionNotice.style.display,"flex");
  assert.equal(heartbeat,undefined);
  assert.equal(launches,0);
  await el.bridgeChooseFolder.handlers.click();
  await el.mainConnect.handlers.click();
  assert.equal(launches,1);
  assert.equal(el.connectionNotice.style.display,"none");
  assert.ok(heartbeat);
  await diffusion.destroy();
  assert.equal(heartbeat,undefined);
});

test("settings OK saves LoRA checkboxes, retries a rejected write and restores the saved state",async()=>{
  const host={app:{version:"24.7",documents:{length:0}},action:{}};
  let style={id:"one",revision:"r1",builtin:false,name:"LoRA test",checkpoints:["a"],linked_edit_style:"",
    loras:[{name:"first.safetensors",strength:.4,enabled:false},{name:"legacy.safetensors",strength:.7}],
    style_prompt:"unchanged",negative_prompt:"",sampler:"Default",sampler_steps:20,cfg_scale:7,
    live_sampler:"Default",live_sampler_steps:8,live_cfg_scale:1};
  const requests=[];
  let released;
  const blocked=new Promise(resolve=>{released=resolve;});
  const ok=data=>({ok:true,json:async()=>data});
  const fetch=async(url,init)=>{
    switch(new URL(url).pathname){
      case "/health": return ok({comfy:catalog.comfy});
      case "/connect": return ok(catalog);
      case "/jobs": return ok({ids:[]});
      case "/styles": {
        if(init.method!=="POST")return ok({styles:[style],samplers:["Default"],models:["a"],loras:["first.safetensors","legacy.safetensors"],editStyles:[],editModels:[]});
        const body=JSON.parse(init.body);
        requests.push(body);
        if(requests.length===1){
          await blocked;
          return {ok:false,status:409,text:async()=>"保存测试被拒绝"};
        }
        style={...style,...body.values,revision:"r2"};
        return ok({style});
      }
      default: assert.fail(url);
    }
  };
  const el=mountPanel(host,fetch);
  const checkbox=()=>el.styleEditor.querySelectorAll("input").find(input=>input.type==="checkbox");
  await wait(0);
  el.settingsToggle.handlers.click();
  el.editStyles.handlers.click();
  await wait(0);
  assert.equal(checkbox().checked,false);
  checkbox().checked=true;
  el.interfaceTab.handlers.click();
  const saving=el.settingsOk.handlers.click();
  await wait(0);
  assert.equal(el.settingsOk.disabled,true);
  await el.settingsOk.handlers.click();
  assert.equal(requests.length,1);
  released();
  await saving;
  assert.equal(el.styleSettings.style.display,"block");
  assert.equal(el.settingsOk.disabled,false);
  assert.equal(checkbox().checked,true);
  assert.match(el.styleEditor.children[0].textContent,/保存测试被拒绝/);
  await el.settingsOk.handlers.click();
  assert.deepEqual(requests.map(({action,id,revision,values})=>({action,id,revision,loras:values.loras})),
    Array.from({length:2},()=>({action:"save",id:"one",revision:"r1",loras:[
      {name:"first.safetensors",strength:.4,enabled:true},{name:"legacy.safetensors",strength:.7}]})));
  el.settingsToggle.handlers.click();
  await wait(0);
  assert.equal(checkbox().checked,true);
  await el.settingsOk.handlers.click();
  assert.equal(requests.length,2);
});

test("history shows newest batches first and preserves a scrolled result when a batch arrives",()=>{
  const root=new Element(), menu=new Element(), controls=new Element(), exports={};
  root.clientHeight=120;root.scrollTop=0;controls.scrollTop=30;
  root.getBoundingClientRect=()=>({top:100});
  Object.defineProperty(root,"scrollHeight",{get:()=>root.children.length*60});
  const document=Object.assign(new Element(),{createElement:tag=>{
    const item=new Element(tag);
    item.getBoundingClientRect=()=>{
      const top=100+root.children.indexOf(item)*60-root.scrollTop;
      return {top,bottom:top+60};
    };
    return item;
  }});
  let restore;
  const settleLayout=()=>{const callback=restore;restore=undefined;callback?.();};
  runInNewContext(readFileSync("dist/plugin/history.js","utf8"),{document,exports,require:()=>panelButtons(document),
    setTimeout: fn=>{restore=fn;return 1;},clearTimeout:()=>{restore=undefined;}});
  let selected;
  const view=new exports.HistoryView(root,menu,String,item=>{selected=item;},()=>{},()=>{},()=>true,String);
  const entry=(id,name,timestamp)=>({id,name,timestamp,preview:id,settings:""});
  const older=entry("older","Legacy",100), other=entry("other","Legacy",102);
  const a={...entry("a","Same prompt",200),batch:{id:"new",order:0,createdAt:200}};
  const b={...entry("b","Same prompt",201),batch:{id:"new",order:1,createdAt:200}};
  const items=[older,b,other,a];
  const thumbs=()=>root.children.filter(item=>item.classList.contains("historyThumb"));
  const order=()=>thumbs().map(face=>face.children[1].getAttribute("src"));
  const click=(face,shiftKey=false)=>face.children[0].handlers.click({ctrlKey:false,shiftKey,detail:1});
  view.show(items);
  assert.deepEqual(order(),["a","b","other","older"]);
  assert.equal(view.followsResult(a),true);
  assert.equal(view.followsResult(older),false);
  assert.equal(root.scrollTop,0);
  root.scrollTop=264;
  click(thumbs()[2]);
  assert.equal(selected,other);
  assert.equal(view.followsResult(a),false);
  const offset=thumbs()[2].getBoundingClientRect().top;
  const latest={...entry("latest","Same prompt",300),batch:{id:"newest",order:0,createdAt:300}};
  view.show([...items,latest],other);
  settleLayout();
  assert.deepEqual(order(),["latest","a","b","other","older"]);
  assert.equal(thumbs()[3].getBoundingClientRect().top,offset);
  assert.equal(thumbs()[3].children[0].getAttribute("aria-pressed"),"true");
  view.rememberScroll();
  root.scrollTop=0;
  view.restoreScroll();
  settleLayout();
  assert.equal(thumbs()[3].getBoundingClientRect().top,offset);
  click(thumbs()[0]);
  click(thumbs()[2],true);
  assert.deepEqual(thumbs().filter(face=>face.children[0].getAttribute("aria-pressed")==="true").map(face=>face.children[1].src),["latest","a","b"]);
  root.scrollTop=0;
  view.show([...items,latest,entry("next","Next",400)]);
  assert.equal(root.scrollTop,0);
  assert.equal(order()[0],"next");
  assert.equal(controls.scrollTop,30);
});

test("the result footer reveals actions on the first selection in generation and upscale", async () => {
  const doc = {id: 34, width: 32, height: 32, layers: [], activeLayers: []};
  const id = "restored";
  const frame = {id: doc.id, docWidth: 32, docHeight: 32, width: 32, height: 32,
    area: {left: 0, top: 0, right: 32, bottom: 32}};
  const json = JSON.stringify({version: 1, slots: [{id, images: {0: "AAAA"}, rows: [
    {id, name: "Saved result", frame, preview: "data:image/png;base64,AAAA", settings: ""}
  ]}]});
  const historyWrites = [];
  const host = {
    app: {version: "24.7", documents: [doc], activeDocument: doc},
    core: {executeAsModal: write => write({})},
    action: {batchPlay: async ([command]) => {
      if (command.property === "photoshopAIDiffusionHistory") historyWrites.push(JSON.parse(command.to.json));
      return command._target?.[0]?._property === "generatorSettings"
        ? [{generatorSettings: {photoshopAIDiffusionHistory: {json}}}] : [{}];
    }}
  };
  const responses = {"/health": {}, "/connect": catalog, "/jobs": {ids: []}};
  const el = mountPanel(host, async url => ({ok: true, json: async () => responses[new URL(url).pathname]}));
  assert.equal(el.result.getAttribute("data-has-selection"), "false");
  for (let i = 0; i < 50 && !el.history.children.length; i++) await wait(10);
  const click = el.history.children.find(child => child.classList.contains("historyThumb"))?.children[0].handlers.click;
  assert.ok(click);
  click({ctrlKey: false, shiftKey: false, detail: 1});
  assert.equal(el.result.getAttribute("data-has-selection"), "true");
  assert.equal(el.apply.disabled, false);
  assert.equal(el.discard.disabled, false);
  el.chooseUpscale.handlers.click();
  assert.equal(el.result.getAttribute("data-has-selection"), "true");
  const space = {key: " ", preventDefault() {}};
  el.history.handlers.keydown(space);
  assert.equal(el.result.getAttribute("data-has-selection"), "false");
  assert.equal(el.apply.disabled, true);
  assert.equal(el.discard.disabled, true);
  el.history.handlers.keydown(space);
  assert.equal(el.result.getAttribute("data-has-selection"), "true");

  const openDiscard = () => {
    const done = el.discard.handlers.click();
    const dialog = el.body.querySelectorAll("dialog")[0];
    assert.equal(dialog.options.title, "丢弃图像");
    assert.equal(dialog.querySelectorAll(".confirmMessage")[0].textContent, "确定要丢弃所选图像吗？");
    const [yes, no] = dialog.querySelectorAll(".panelButton");
    assert.deepEqual([yes.textContent, no.textContent], ["是", "否"]);
    return {done, dialog, yes, no};
  };
  const canceled = openDiscard();
  canceled.no.handlers.click();
  await canceled.done;
  const dismissed = openDiscard();
  dismissed.dialog.dismiss();
  await dismissed.done;
  assert.deepEqual(historyWrites, []);
  assert.equal(el.result.getAttribute("data-has-selection"), "true");
  assert.equal(el.body.querySelectorAll("dialog").length, 0);

  const confirmed = openDiscard();
  confirmed.yes.handlers.click();
  await confirmed.done;
  assert.deepEqual(historyWrites, [{version: 1, slots: []}]);
  assert.equal(el.history.querySelectorAll(".historyThumb").length, 0);
  assert.equal(el.result.getAttribute("data-has-selection"), "false");
  assert.equal(el.body.querySelectorAll("dialog").length, 0);
});

test("upscaling uses the submitted destination and history exposes both choices", async () => {
  const doc = {id: 34, width: 4, height: 2, layers: [], activeLayers: []};
  const area = {left: 0, top: 0, right: 4, bottom: 2};
  let finishLast;
  const lastJob = new Promise(resolve => { finishLast = resolve; });
  let submissions = 0, archived;
  const writes = [];
  const host = {
    app: {version: "24.7", documents: [doc], activeDocument: doc},
    core: {executeAsModal: work => work({})},
    imaging: {getPixels: async () => ({sourceBounds: area, imageData: {width: 4, height: 2,
      components: 3, componentSize: 8, getData: async () => new Uint8Array(24), dispose() {}}}),
      createImageDataFromBuffer() {}, putPixels() {}},
    action: {batchPlay: async ([command]) => {
      if (command.property === "photoshopAIDiffusionHistory") archived = JSON.parse(command.to.json);
      return [{}];
    }}
  };
  const json = data => ({ok: true, json: async () => data});
  const fetch = async (url, request = {}) => {
    const path = new URL(url).pathname;
    if (path === "/health") return json({});
    if (path === "/connect") return json(catalog);
    if (path === "/jobs" && request.method === "POST") {
      const id = "up-" + ++submissions;
      return json({jobs: [{id, width: 8, height: 4, seed: 1}]});
    }
    if (path === "/jobs") return json({ids: ["up-1","up-2","up-3"]});
    if (path === "/context") return json({target: area, context: area, invert: false});
    if (path === "/jobs/up-3") await lastJob;
    if (/^\/jobs\/up-\d+$/.test(path)) return json({state: "done", progress: 1});
    if (/^\/jobs\/up-\d+\/(preview|archive|pixels)$/.test(path)) {
      return {ok: true, arrayBuffer: async () => new ArrayBuffer(path.endsWith("pixels") ? 128 : 3)};
    }
    assert.fail(path);
  };
  const el = mountPanel(host, fetch, {"./host.js": {
    ...require("../dist/plugin/host.js"),
    writeUpscaledPixels: async (_host, bytes, target) => {
      assert.equal(bytes.length, 128);
      writes.push(JSON.parse(JSON.stringify(target)));
    }
  }});
  const until = async (check) => {
    for (let i = 0; i < 100 && !check(); i++) await wait(10);
    assert.ok(check(), el.status.textContent);
  };
  el.factor.value = "2";
  el.chooseUpscale.handlers.click();
  await until(() => !el.generate.disabled);
  await el.generate.handlers.click({ctrlKey: false});
  await until(() => writes.length === 1 && archived?.slots[0]?.rows[0]?.used && !el.generate.disabled);
  assert.equal(writes[0].destination, "new");
  assert.deepEqual(archived.slots[0].rows[0].upscale, {width: 8, height: 4});

  el.upscaleCurrent.checked = true;
  el.upscaleCurrent.handlers.change();
  assert.match(el.targetSize.textContent, /4 × 2.*8 × 4/);
  const submission = el.generate.handlers.click({ctrlKey: false});
  el.upscaleCurrent.checked = false;
  await submission;
  await until(() => writes.length === 2 && !el.generate.disabled);
  assert.equal(writes[1].destination, "current");
  assert.deepEqual(writes[1].before, {width: 4, height: 2});

  const selectThumb = () => {
    const thumb = el.history.querySelectorAll(".historyThumb")[0];
    thumb.children[0].handlers.click({ctrlKey: true, detail: 1});
    assert.equal(el.result.getAttribute("data-upscale"), "true");
    assert.equal(el.apply.textContent, "应用到当前文档");
    assert.equal(el.applyNewDocument.textContent, "打开为新文档");
    return thumb;
  };
  const thumb = selectThumb();
  thumb.querySelectorAll(".historyApply")[0].children[0].handlers.click({stopPropagation() {}});
  const [dialog] = el.body.querySelectorAll("dialog");
  const choices = dialog.querySelectorAll(".panelButton");
  assert.deepEqual(choices.map(button => button.textContent), ["应用到当前文档", "打开为新文档", "取消"]);
  choices[2].handlers.click();
  await until(() => !el.apply.disabled);
  assert.equal(writes.length, 2);
  await el.apply.handlers.click();
  assert.equal(writes[2].destination, "current");
  selectThumb();
  await el.applyNewDocument.handlers.click();
  assert.equal(writes[3].destination, "new");
  assert.equal(el.body.querySelectorAll("dialog").length, 0);

  el.upscaleCurrent.checked = true;
  await el.generate.handlers.click({ctrlKey: false});
  try {
    assert.equal(submissions, 3);
    const other = {id: 35, width: 12, height: 8, layers: [], activeLayers: []};
    host.app.documents.push(other);
    host.app.activeDocument = other;
  } finally { finishLast(); }
  await until(() => archived?.slots.some(slot => slot.id === "up-3"));
  assert.equal(writes.length, 4, "the result stays in the source history after switching documents");
});

test("history placement follows verified resize, crop, undo and PSD restore", async () => {
  const {HistoryGeometryTracker,historyPlacement}=require("../dist/plugin/history-geometry.js");
  const doc={id:12,width:100,height:80,activeHistoryState:{id:1}};
  const host={action:{batchPlay: async () => [{}]}};
  const geometry=new HistoryGeometryTracker(host);
  const original={id:12,docWidth:100,docHeight:80,width:40,height:20,
    area:{left:30,top:10,right:70,bottom:30},geometry:geometry.current(doc)};
  const change=(width,height,id)=>Object.assign(doc,{width,height,activeHistoryState:{id}});

  change(200,160,2);
  geometry.action(doc,"imageSize",{});
  const scaled=geometry.current(doc);
  let placed=historyPlacement(original,scaled,false);
  assert.deepEqual(placed.frame.area,{left:60,top:20,right:140,bottom:60});
  assert.equal(placed.query,"?placement=40,20,80,40,0,0,80,40");
  assert.equal(placed.adjustable,false);

  change(220,170,3);
  geometry.action(doc,"canvasSize",{horizontal:{_value:"right"},vertical:{_value:"center"}});
  placed=historyPlacement(original,geometry.current(doc),false);
  assert.deepEqual(placed.frame.area,{left:80,top:25,right:160,bottom:65});

  change(120,85,4);
  geometry.action(doc,"crop",{to:{left:90,top:15,right:210,bottom:100}});
  const cropped=geometry.current(doc);
  placed=historyPlacement(original,cropped,false);
  assert.deepEqual(placed.frame.area,{left:-10,top:10,right:70,bottom:50});
  assert.equal(placed.query,"?placement=40,20,80,40,0,0,80,40");
  assert.equal(placed.offCanvas,false);

  const upscaled=geometry.upscaled(doc,{width:240,height:170});
  change(240,170,5);
  geometry.commit(doc,upscaled);
  const reopened=new HistoryGeometryTracker(host);
  reopened.restore(doc,[JSON.parse(JSON.stringify(upscaled))]);
  assert.deepEqual(historyPlacement(original,reopened.current(doc),false).frame.area,{left:-20,top:20,right:140,bottom:100});
  change(200,160,2);
  assert.equal(geometry.current(doc),scaled);
  change(120,85,4);
  assert.equal(geometry.current(doc),cropped);

  change(160,120,6);
  geometry.action(doc,"canvasSize",{});
  const unknown=geometry.current(doc);
  placed=historyPlacement(original,unknown,false);
  assert.equal(placed.adjustable,true);
  assert.deepEqual(placed.frame.area,original.area);
  assert.deepEqual(historyPlacement(original,unknown,true).frame.area,{left:48,top:15,right:112,bottom:45});
  const legacy={...original,geometry:undefined};
  assert.deepEqual(historyPlacement(legacy,unknown,true).frame.area,{left:48,top:15,right:112,bottom:45});
  placed=historyPlacement(legacy,{...unknown,width:15,height:15},false);
  assert.deepEqual(placed.frame.area,original.area);
  assert.equal(placed.query,"");
  assert.equal(placed.offCanvas,true);
});

test("a resized PSD previews and applies archived history with the same selected alignment", async () => {
  const doc={id:35,width:128,height:128,layers:[],activeLayers:[],activeHistoryState:{id:1}};
  const frame={id:35,docWidth:64,docHeight:64,width:16,height:12,area:{left:11,top:7,right:27,bottom:19}};
  const id="old-local-edit";
  const item={id,frame,name:"旧历史",settings:"",preview:"data:image/png;base64,AAAA"};
  const recent={...item,id:"recent",name:"当前尺寸历史",frame:{...frame,docWidth:128,docHeight:128}};
  const state={photoshopAIDiffusionHistory:{json:JSON.stringify({version:1,slots:
    [item,recent].map(row=>({id:row.id,rows:[row],images:{0:"AAAA"}}))})}};
  const writes=[], placements=[];
  let next=0, notify;
  const host={
    app:{version:"24.7",documents:[doc],activeDocument:doc},
    core:{executeAsModal:async work=>work({hostControl:{
      suspendHistory:async()=>1,resumeHistory:async()=>{},
    }})},
    imaging:{
      getPixels() {},
      createImageDataFromBuffer:async(pixels,{width,height})=>{
        assert.equal(pixels.length,width*height*4);
        return {width,height,dispose(){}};
      },
      putPixels:async({layerID,imageData,targetBounds})=>{
        const name=doc.layers.find(layer=>layer.id===layerID).name;
        writes.push({name,width:imageData.width,height:imageData.height,...targetBounds});
      },
    },
    action:{addNotificationListener:async (events, callback)=>{
      assert.ok(events.includes("imageSize"));
      notify=callback;
    },batchPlay:async commands=>commands.map(command=>{
      if(command._obj==="get")return {generatorSettings:state};
      if(command._obj==="set")state[command.property]=command.to;
      if(command._obj==="delete")doc.layers=doc.layers.filter(layer=>layer.id!==command._target[0]._id);
      return {};
    })},
  };
  doc.createLayer=async ({name})=>{
    const layer={id:++next,name,move(){}};
    doc.layers.unshift(layer);
    return layer;
  };
  const el=mountPanel(host,async url=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname==="/health" || pathname==="/jobs" || pathname==="/connect")
      return {ok:true,json:async()=>pathname==="/connect"?catalog:{ids:[]}};
    if(pathname==="/history/pixels")return {ok:true,arrayBuffer:async()=>new ArrayBuffer(16*12*4)};
    assert.equal(pathname,"/history/placed-pixels");
    placements.push(searchParams.get("placement"));
    return {ok:true,arrayBuffer:async()=>new ArrayBuffer(32*24*4)};
  });
  const until=async check=>{
    for(let i=0;i<70 && !check();i++)await wait(10);
    assert.ok(check(),el.status.textContent);
  };
  const thumb=name=>el.history.querySelectorAll(".historyThumb")
    .find(face=>face.children[0].getAttribute("aria-label")===name)?.children[0];
  await until(()=>thumb("旧历史"));
  thumb("旧历史").handlers.click({ctrlKey:false,shiftKey:false,detail:1});
  await until(()=>writes.length===1);
  assert.deepEqual(writes[0],{name:"[预览] 旧历史",width:16,height:12,left:11,top:7});
  assert.equal(el.alignHistory.textContent,"按画布比例对齐");
  el.alignHistory.handlers.click();
  await until(()=>writes.length===2);
  assert.deepEqual(writes[1],{name:"[预览] 旧历史",width:32,height:24,left:22,top:14});
  await el.apply.handlers.click();
  assert.deepEqual(writes[2],{...writes[1],name:"旧历史"});
  assert.deepEqual(placements,["16,12,32,24,0,0,32,24","16,12,32,24,0,0,32,24"]);
  assert.deepEqual([doc.width,doc.height,doc.layers.length],[128,128,1]);

  Object.assign(doc,{width:256,height:256,activeHistoryState:{id:2}});
  notify("imageSize",{documentID:doc.id});
  thumb("当前尺寸历史").handlers.click({ctrlKey:false,shiftKey:false,detail:1});
  await until(()=>writes.length===4);
  assert.deepEqual(writes[3],{...writes[1],name:"[预览] 当前尺寸历史"});
  assert.equal(el.alignHistory.style.display,"none");

  Object.assign(doc,{width:24,height:18,activeHistoryState:{id:3}});
  notify("crop",{documentID:doc.id,to:{left:28,top:11,right:52,bottom:29}});
  await until(()=>writes.length===5);
  assert.deepEqual(writes[4],{name:"[预览] 当前尺寸历史",width:32,height:24,left:-6,top:3});
  await el.apply.handlers.click();
  assert.deepEqual(writes[5],{...writes[4],name:"当前尺寸历史"});
  assert.equal(placements.at(-1),"16,12,32,24,0,0,32,24");
  assert.deepEqual([doc.width,doc.height,doc.layers.length],[24,18,2]);
});

test("document history retains full images within the upstream disk budget and serializes changes",async()=>{
  const {HistoryDocuments,archivedBody}=require("../dist/plugin/history-document.js");
  const properties={other:{json:"单独的属性"}};
  let reject=false;
  const host={app:{activeDocument:{id:1}},action:{batchPlay:async ([op])=>{
    if(op._obj==="get")return [{generatorSettings:properties}];
    if(op._obj==="select"){host.app.activeDocument={id:op._target[0]._id};return [{}];}
    if(reject)return [{_obj:"error",message:"写入失败"}];
    properties[op.property]=op.to;return [{}];
  }},core:{executeAsModal:async fn=>fn()}};
  const rows=id=>[{id,name:id,settings:"",preview:"data:image/png;base64,AAAA",state:"done",
    frame:{id:1,docWidth:4,docHeight:4,width:2,height:2,components:3,area:{left:1,top:1,right:3,bottom:3}}}];
  const docs=new HistoryDocuments(host),a=rows("a"),b=rows("b"),c=rows("c");
  c[0].batch={id:"c",order:1,createdAt:345};
  await Promise.all([docs.add(a,{0:"AQID"},7),docs.add(b,{0:"BAUG"},7)]);
  await docs.update(b[0],false);
  await docs.add(c,{0:"BwgJ"},7);
  const reopened=new HistoryDocuments(host),read=await reopened.read(2);
  assert.deepEqual(read.map(r=>[r.id,r.frame.id,!!r.used]),[["b",2,true],["c",2,false]]);
  assert.deepEqual(read[1].batch,c[0].batch);
  assert.deepEqual([...new Uint8Array(archivedBody(reopened.image(read[0]),Uint8Array.of(42).buffer).data)],[4,5,6,42]);
  reject=true;await assert.rejects(reopened.update(read[0],true),/写入失败/);
  reject=false;await reopened.update(read[0],true);
  assert.deepEqual((await reopened.read(2)).map(r=>r.id),["c"]);assert.equal(properties.other.json,"单独的属性");
  await reopened.add(rows("oversize"),{0:"AAECAwQFBgc="},7);
  assert.deepEqual(await new HistoryDocuments(host).read(1),[]);
});

test("upscale history writes to the source and restores the new document even if saving fails", async () => {
  const {HistoryDocuments}=require("../dist/plugin/history-document.js");
  const source={id:1}, opened={id:2};
  const selections=[], properties={};
  let reject=false;
  const host={
    app:{activeDocument:source,documents:[source,opened]},
    core:{executeAsModal:async work=>work()},
    action:{batchPlay:async ([op])=>{
      if(op._obj==="select"){
        const id=op._target[0]._id;
        host.app.activeDocument=host.app.documents.find(doc=>doc.id===id);
        selections.push(id);
        return [{}];
      }
      if(op._obj==="get")return [{generatorSettings:properties}];
      if(host.app.activeDocument.id!==op._target[1]._id || reject)
        return [{_obj:"error",message:"命令“设置”当前不可用。"}];
      properties[op.property]=op.to;
      return [{}];
    }}
  };
  const history=new HistoryDocuments(host);
  const item={id:"upscale",name:"放大",frame:{id:source.id,area:{left:0,top:0,right:8,bottom:8}},
    preview:"data:image/png;base64,AAAA",settings:"",state:"done",upscale:{width:16,height:16}};
  await history.add([item],{0:"AAAA"},1024);
  assert.deepEqual(selections,[]);
  host.app.activeDocument=opened;
  reject=true;
  await assert.rejects(history.update(item,false),/命令“设置”当前不可用/);
  assert.equal(host.app.activeDocument,opened);
  assert.equal((await history.read(source.id))[0].used,undefined);
  reject=false;
  await history.update(item,false);
  assert.equal(host.app.activeDocument,opened);
  assert.equal((await new HistoryDocuments(host).read(source.id))[0].used,true);
  assert.deepEqual(selections,[1,2,1,2]);
});

test("PSD graph settings serialize concurrent edits by document and keep failed writes retryable",async()=>{
  const {GraphDocuments}=require("../dist/plugin/graph-document.js");
  const storage=new Map(), writes=[];
  let reject=false,release;
  const gate=new Promise(r=>{release=r;});
  const host={app:{documents:[{id:1,name:"甲.psd"},{id:2,name:"乙.psd"}]},
    core:{executeAsModal:async (cb,options)=>{assert.equal(options.interactive,true);await gate;await cb();}},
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
  const document = Object.assign(new Element(),{getElementById:element,createElement:()=>new Element(),body:new Element()});
  const buttons = panelButtons(document);
  const popups=panelPopups(document,buttons);
  runInNewContext(readFileSync("dist/plugin/graph.js","utf8"),{exports:module,
    require:id=>id==="./panel-button.js"?buttons:id==="./popup-menu.js"?popups:uxp,
    document,setTimeout});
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
  let connectedAddress = catalog.comfy;
  async function fetch(url, options) {
    const address = new URL(url);
    assert.equal(address.origin, "http://localhost:7823");
    const path = address.pathname; calls.push(path);
    if (path === "/health") {
      assert.equal(Object.hasOwn(options, "body"), false);
      assert.equal(Object.hasOwn(options.headers, "Content-Type"), false);
    }
    if (offline) throw Error("ECONNREFUSED");
    if (path === "/connect" && options.body) connectedAddress = "http://" + JSON.parse(options.body).server_url;
    const data = {"/health": {exchange: "folder", bridge:"0.5.0", comfy:connectedAddress},
      "/connect": {...catalog,comfy:connectedAddress,promptLines:3,promptLinesLive:3,
        performance:{maxPixels:2,tiledVae:true}}, "/jobs": {ids: []}}[path];
    assert.ok(data);
    return { ok: true, json: async () => data };
  }
  const storage=new Map();
  const elements = mountPanel(host,fetch,{},storage);
  await wait(0);
  assert.match(elements.connectionError.textContent, /ECONNREFUSED/);
  assert.equal(elements.serverUrl.value, "127.0.0.1:8188");
  assert.equal(elements.serverUrlLabel.textContent, "服务器网址");
  assert.equal(elements.connectionNotice.style.display, "flex");
  assert.equal(elements.settingsDialog.options, undefined);
  elements.settingsToggle.handlers.click();
  assert.equal(elements.settingsDialog.options.title, "配置图像扩散");
  assert.equal(elements.connectionSettings.style.display, "block");
  elements.interfaceTab.handlers.click();
  assert.equal(elements.connectionSettings.style.display, "none");
  assert.equal(elements.interfaceSettings.style.display, "block");
  await elements.settingsOk.handlers.click();
  assert.equal(elements.connect.disabled, false);
  assert.equal(elements.style.disabled, true);
  assert.equal(elements.lang.value,"zh");
  elements.lang.value = "zh";
  elements.lang.handlers.change();
  assert.equal(elements.connect.textContent, "连接");
  offline = false;
  elements.serverUrl.value = "127.0.0.1:7823";
  await elements.connect.handlers.click();
  assert.match(elements.connectionError.textContent, /请输入本机 ComfyUI/);
  assert.deepEqual(calls, ["/health"]);
  elements.serverUrl.value = "http://localhost:8190/";
  await elements.connect.handlers.click();
  assert.deepEqual(calls, ["/health", "/health", "/connect", "/jobs"]);
  assert.equal(elements.connectionError.textContent, "");
  assert.deepEqual(elements.styleMenu.children.map(o => o["data-style-id"] || o.role), ["two","separator","one"]);
  const [button,art] = elements.styleMenu.children[0].children;
  assert.equal(button.className, "panelButton commandHit");
  assert.equal(art.children[0].width, "16px");
  assert.equal(art.children[0].height, "16px");
  assert.match(elements.connection.textContent, /已连接 · http:\/\/127\.0\.0\.1:8190 · .+/);
  assert.equal(storage.get("comfyServerAddress"),"127.0.0.1:8190");
  assert.equal(elements.positive.style.height,"61px");
  assert.match(elements.performanceProfile.textContent,/2 MP.*分块 VAE 开启/);
  assert.match(elements.sampling.textContent, /euler/);
  elements.style.handlers.click();
  elements.styleMenu.children[0].handlers.click();
  assert.equal(elements.styleLabel.textContent,"Two ★");
  assert.equal(elements.styleIcon.src,"assets/sd-version-flux-2-dark.png");
  assert.match(elements.sampling.textContent, /dpmpp_2m.*20.*CFG 7/);
  assert.equal(elements.generate.disabled, true); // no host document
  assert.equal(elements.generate.getAttribute("aria-disabled"), "true");
  assert.equal(elements.generate.getAttribute("tabindex"), "-1");
  elements.panelLayout.getBoundingClientRect=()=>({left:0,top:0,right:320,bottom:440,width:320,height:440});
  elements.workspaceFace.getBoundingClientRect=()=>({left:0,top:0,right:34,bottom:25,width:34,height:25});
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

test("Add Content reaches the Bridge after reading the mask and pixels inside separate modal calls",async()=>{
  const whole={left:0,top:0,right:4,bottom:4}, selection={left:1,top:1,right:3,bottom:3};
  const doc={id:30,width:4,height:4,activeLayers:[],layers:[],activeHistoryState:{id:1}};
  let modal=false, packet;
  const reads=[];
  const raster=(bounds,components,bytes)=>({sourceBounds:bounds,imageData:{
    width:bounds.right-bounds.left,height:bounds.bottom-bounds.top,components,componentSize:8,
    async getData(){assert.equal(modal,true);return bytes;},
    dispose(){assert.equal(modal,true);}
  }});
  const host={app:{activeDocument:doc,documents:[doc],version:"24.7"},
    action:{batchPlay:async()=>[{selection}]},
    core:{async executeAsModal(fn){
      assert.equal(modal,false);modal=true;
      try{return await fn();}finally{modal=false;}
    }},
    imaging:{
      async getSelection({sourceBounds}){assert.equal(modal,true);reads.push(sourceBounds);return raster(selection,1,Uint8Array.of(255,127,191,255));},
      async getPixels({sourceBounds}){assert.equal(modal,true);reads.push(sourceBounds);return raster(whole,4,new Uint8Array(64).fill(80));},
      createImageDataFromBuffer(){},putPixels(){}
    }
  };
  const json=data=>({ok:true,json:async()=>data});
  const fetch=async(url,init={})=>{
    assert.equal(modal,false);
    const path=new URL(url).pathname;
    if (path==="/health") return json({});
    if (path==="/connect") return json(catalog);
    if (path==="/context") {
      assert.equal(JSON.parse(init.body).mode,"add_object");
      return json({target:selection,context:whole,invert:false});
    }
    if (path==="/jobs" && init.method==="POST") {
      const body=Buffer.from(init.body), n=body.readUInt32BE();
      packet={meta:JSON.parse(body.subarray(4,4+n)),pixels:body.subarray(4+n)};
      return {ok:false,status:409,text:async()=>"Stopped after capture for test"};
    }
    if (path==="/jobs") return json({ids:[]});
    assert.fail(path);
  };
  const el=mountPanel(host,fetch);
  const addContent=()=>el.modeMenu.children.map(row=>row.children[0]).find(b=>b["aria-label"]==="Add Content");
  for(let i=0;i<100 && (el.generate.disabled || !addContent());i++)await wait(10);
  const choice=addContent();
  assert.ok(choice);
  choice.handlers.click();
  await wait(0);
  el.positive.value="保留原画结构。".repeat(160)+"最后一句";
  await el.generate.handlers.click({ctrlKey:false});
  assert.deepEqual(reads,[selection,whole],el.status.textContent);
  assert.equal(packet.meta.prompt,el.positive.value);
  assert.equal(packet.meta.mode,"add_object");
  assert.deepEqual(packet.meta.mask,[1,1,2,2]);
  assert.deepEqual([...packet.pixels.subarray(64)],[255,127,191,255]);
  assert.match(el.status.textContent,/Stopped after capture for test/);
});

test("a GIF submits its own frames and switching to Upscale clears the animation progress", async () => {
  const area={left:0,top:0,right:4,bottom:4};
  const doc={id:41,width:4,height:4,path:"C:/Art/animation.gif",activeLayers:[],layers:[],
    activeHistoryState:{id:1}};
  let cursor=1, notify, upscalePacket, stopAnimation=false, animationPolls=0;
  const positions=[], frames=[];
  const host={app:{activeDocument:doc,documents:[doc],version:"24.7"},
    action:{
      async addNotificationListener(_events,listen){notify=listen;},
      async batchPlay(commands){
        return commands.map(command=>{
          if(command._obj==="select" && command._target[0]._ref==="animationFrameClass"){
            cursor=command._target[0]._index-1;
            return {};
          }
          if(command._obj!=="get")return {};
          const [{_property:property},target]=command._target;
          if(target?._ref==="timeline")return property==="enabled"?{enabled:false}:{_obj:"error"};
          if(target?._ref==="animationClass"){
            if(property==="currentFrame")positions.push(cursor);
            return {[property]:({enabled:true,frameCount:3,currentFrame:cursor,animationLoopCount:0})[property]};
          }
          if(target?._ref==="animationFrameClass" && property==="animationFrameDelay")return {animationFrameDelay:0.15};
          return {};
        });
      }
    },
    core:{executeAsModal:async work=>work()},
    imaging:{
      async getPixels(){return {sourceBounds:area,imageData:{width:4,height:4,componentSize:8,components:3,
        getData:async()=>new Uint8Array(48).fill(20+cursor),dispose(){}}};},
      createImageDataFromBuffer(){},putPixels(){}
    }};
  const json=data=>({ok:true,json:async()=>data});
  const fetch=async(url,init={})=>{
    const path=new URL(url).pathname;
    if(path==="/health")return json({});
    if(path==="/connect")return json({...catalog,animation_sampling:true});
    if(path==="/jobs" && init.method!=="POST")return json({ids:[]});
    if(path==="/context")return json({target:area,context:area,invert:false});
    if(path==="/jobs" && init.method==="POST"){
      const body=Buffer.from(init.body), size=body.readUInt32BE();
      const packet={meta:JSON.parse(body.subarray(4,4+size)),pixels:body.subarray(4+size)};
      if(packet.meta.upscale){
        upscalePacket=packet;
        return {ok:false,status:409,text:async()=>"Stopped after upscale submission"};
      }
      frames.push(packet);
      return json({id:"gif-"+frames.length});
    }
    if(path.startsWith("/jobs/gif-")){
      animationPolls++;
      return json({state:stopAnimation?"cancelled":"running",progress:0.6});
    }
    assert.fail(path);
  };
  const folder={nativePath:"C:/Art/GIF output",createFolder:async()=>folder};
  const el=mountPanel(host,fetch,{"./png-host.js":{chooseAnimationFolder:async()=>folder},
    "./recording.js":require("../dist/plugin/recording.js")});
  for(let i=0;i<100 && el.generate.disabled;i++)await wait(10);
  el.chooseAnimation.handlers.click();
  for(let i=0;i<100 && !positions.length;i++)await wait(10);
  assert.deepEqual(positions,[1]);
  assert.equal(el.generateLabel.textContent,"生成动画");
  assert.equal(el.generate.disabled,false,el.documentState.textContent);

  cursor=2;
  notify();
  for(let i=0;i<100 && !positions.includes(2);i++)await wait(10);
  assert.deepEqual(positions,[1,2]);
  assert.equal(el.generate.disabled,false,el.documentState.textContent);
  el.strengthNumber.value="50";
  el.strengthNumber.handlers.change();
  try {
    await el.generate.handlers.click({ctrlKey:false});
    assert.equal(frames.length,3,el.status.textContent);
    assert.equal(frames[0].meta.strength,0.5);
    assert.equal(frames[0].meta.animation_quality,"fast");
    assert.deepEqual(frames.map(f=>f.pixels[0]),[20,21,22]);
    assert.equal(cursor,2);
    assert.equal(el.status.textContent,"正在生成");
    assert.equal(el.progress.getAttribute("value"),"60");

    el.factor.value="2";
    el.refineUpscale.checked=true;
    el.upStrength.value="30";
    el.guidance.value="50";
    const initialModel = el.upscaler.getAttribute("value");
    el.upscaler.value = undefined;
    el.upscaler.getAttribute = key => key === "value" ? initialModel : undefined;
    el.chooseUpscale.handlers.click();
    assert.equal(el.generateLabel.textContent,"放大");
    assert.equal(el.generate.disabled,false,el.documentState.textContent);
    assert.equal(el.generate.getAttribute("aria-disabled"),"false");
    assert.equal(el.generate.getAttribute("tabindex"),"0");
    assert.equal(el.status.textContent,"");
    assert.equal(el.progress.getAttribute("value"),"0");
    const polls=animationPolls;
    for(let i=0;i<100 && animationPolls===polls;i++)await wait(10);
    assert.ok(animationPolls>polls);
    assert.equal(el.status.textContent,"");
    assert.equal(el.progress.getAttribute("value"),"0");

    const space={key:" ",ctrlKey:false,preventDefault(){},stopPropagation(){}};
    el.generate.handlers.keydown({...space,repeat:true});
    assert.equal(upscalePacket,undefined);
    el.generate.handlers.keydown(space);
    for(let i=0;i<100 && !upscalePacket;i++)await wait(10);
    assert.equal(el.generate.getAttribute("data-pressed"),undefined);
    assert.match(el.status.textContent,/Stopped after upscale submission/);
    assert.equal(upscalePacket.meta.upscale.model,"real-upscaler.pth");
    assert.equal(upscalePacket.meta.upscale.factor,2);
    assert.equal(upscalePacket.meta.upscale.refine,true);
    assert.equal(upscalePacket.meta.strength,0.3);
    assert.deepEqual([...upscalePacket.pixels],Array(48).fill(22));
  } finally {
    stopAnimation=true;
  }
});

test("large whole-canvas refine sends a scaled sample while keeping the original output size", async () => {
  const doc={id:17,width:5658,height:2476,layers:[],activeLayers:[]};
  const whole={left:0,top:0,right:doc.width,bottom:doc.height};
  const target={width:2048,height:896};
  let capture;
  const host={app:{activeDocument:doc,documents:[doc],version:"24.7"},
    action:{batchPlay:async()=>[{}]},core:{executeAsModal:fn=>fn()},
    imaging:{getPixels:async options=>{
      assert.deepEqual({...options.targetSize},target);
      assert.deepEqual({...options.sourceBounds},whole);
      return {level:1,sourceBounds:{left:0,top:0,right:2829,bottom:1238},imageData:{
        ...target,components:3,componentSize:8,getData:async()=>new Uint8Array(target.width*target.height*3),dispose(){}
      }};
    },createImageDataFromBuffer(){},putPixels(){}}};
  const json=data=>({ok:true,json:async()=>data});
  const fetch=async(url,init={})=>{
    const path=new URL(url).pathname;
    if(path==="/health")return json({});
    if(path==="/connect")return json({...catalog,large_canvas:true});
    if(path==="/context"){
      assert.deepEqual(JSON.parse(init.body),{full_canvas:true,width:doc.width,height:doc.height,
        strength:.62,style:"one",editing:false,resolution:1});
      return json(target);
    }
    if(path==="/jobs" && init.method==="POST"){
      const body=Buffer.from(init.body), size=body.readUInt32BE();
      capture={meta:JSON.parse(body.subarray(4,4+size)),bytes:body.length-4-size};
      return {ok:false,status:409,text:async()=>"Acceptance stopped before submitting"};
    }
    if(path==="/jobs")return json({ids:[]});
    assert.fail(path);
  };
  const el=mountPanel(host,fetch);
  for(let i=0;i<100 && el.generate.disabled;i++)await wait(10);
  el.strengthNumber.value="62";
  el.strengthNumber.handlers.change();
  await el.generate.handlers.click({ctrlKey:false});
  assert.match(el.status.textContent,/Acceptance stopped/);
  assert.deepEqual(capture.meta.canvas,[doc.width,doc.height]);
  assert.deepEqual([capture.meta.width,capture.meta.height,capture.bytes],[target.width,target.height,target.width*target.height*3]);
  assert.equal(capture.meta.mask,undefined);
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

test("live stop cancels a running job or a submission acknowledged after the click",async()=>{
  const doc={id:20,width:2,height:2,activeLayers:[],layers:[]};
  const area={left:0,top:0,right:2,bottom:2};
  const host={app:{activeDocument:doc,documents:[doc],version:"24.7"},action:{batchPlay:async()=>[{}]},
    core:{executeAsModal:fn=>fn()},imaging:{getPixels:async()=>({sourceBounds:area,imageData:{width:2,height:2,
      components:3,componentSize:8,getData:async()=>new Uint8Array(12),dispose(){}}}),createImageDataFromBuffer(){},putPixels(){}}};
  const json=data=>({ok:true,json:async()=>data});
  const cancelled=[],released=[];
  let posts=0, reads=0, acknowledge;
  const fetch=async(url,init={})=>{
    const path=new URL(url).pathname;
    if(path==="/health")return json({});
    if(path==="/connect")return json(catalog);
    if(path==="/jobs" && init.method==="POST"){
      if(++posts===1)return json({id:"first"});
      return new Promise(resolve=>{acknowledge=()=>resolve(json({id:"second"}));});
    }
    if(path==="/jobs")return json({ids:[]});
    if(path.endsWith("/cancel")){cancelled.push(path);return json({cancelled:true});}
    if(init.method==="DELETE"){released.push(path);return {ok:true};}
    if(path==="/jobs/first"){
      if(++reads===1)return json({state:"queued",progress:0});
      if(reads===2)return json({state:"running",progress:.37});
      return new Promise(()=>{});
    }
    assert.fail(path);
  };
  const el=mountPanel(host,fetch);
  const until=async(fn)=>{
    for(let i=0;i<160;i++){if(fn())return;await wait(10);}
    assert.fail("panel timeout: "+el.status.textContent+" / "+el.liveProgress.textContent);
  };
  await until(()=>!el.generate.disabled);
  el.chooseLive.handlers.click();
  el.livePlay.handlers.click();
  try {
    await until(()=>el.liveProgress.textContent==="正在排队");
    await until(()=>el.liveProgress.textContent==="正在生成 · 37%");
    assert.equal(el.liveProgressBar["aria-valuenow"],"37");
    assert.equal(el.liveProgressFill.style.width,"37%");
    await until(()=>reads===3);
    el.livePlay.handlers.click();
    await until(()=>released.length===1);
    assert.equal(el.liveStatus.style.display,"none");
    el.livePlay.handlers.click();
    await until(()=>!!acknowledge);
    assert.equal(el.liveProgress.textContent,"正在提交实时预览");
    el.livePlay.handlers.click();
    acknowledge();
    await until(()=>released.length===2);
    assert.deepEqual(cancelled,["/jobs/first/cancel","/jobs/second/cancel"]);
    assert.deepEqual(released,["/jobs/first","/jobs/second"]);
    assert.equal(posts,2);
  } finally { if(el.livePlay["aria-pressed"]==="true")el.livePlay.handlers.click(); }
});

test("recording starts playback and drains the last frame before importing; a failed import can be retried", async()=>{
  const area={left:0,top:0,right:2,bottom:2};
  const layer={id:4,name:"画稿",bounds:area,kind:"pixel"};
  const doc={id:5,path:"C:/art/work.psd",width:2,height:2,activeLayers:[layer],layers:[layer],activeHistoryState:{id:1}};
  const host={app:{activeDocument:doc,documents:[doc],version:"24.7"},action:{batchPlay:async()=>[{}]},
    core:{executeAsModal:fn=>fn()},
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
  }, async(packet,frame)=>{
    assert.equal(++concurrent,1);
    starts.push(time); inputs.push(packet.body[0]);
    if (inputs.length===1) { time+=2000; revision++; }
    else { scheduler.stop(); await frame.stopped; assert.equal(frame.current(),false); }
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
  scheduler.start(); await Promise.resolve(); scheduler.stop();
  finish({body:Uint8Array.of(1),location:"doc"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(scheduler.active,false);
});

test("styles follow the active document and recent stars follow accepted work", () => {
  const nodes = Object.fromEntries(["style","stylePicker","styleMenu","styleIcon","styleLabel","styleRow"].map(id=>[id,new Element()]));
  const document = Object.assign(new Element(),{getElementById:id=>nodes[id],createElement:()=>new Element()});
  const values = new Map(), exports = {};
  const localStorage = {getItem:key=>values.get(key) ?? null,setItem:(key,value)=>values.set(key,value)};
  const buttons=panelButtons(document),popups=panelPopups(document,buttons);
  runInNewContext(readFileSync("dist/plugin/style-picker.js","utf8"),{document,exports,localStorage,require:id=>id==="./popup-menu.js"?popups:buttons});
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

test("strength renders every drag value and saves only when the gesture ends", () => {
  const slider=new Element(), handle=new Element(), fill=new Element();
  slider.getBoundingClientRect=()=>({left:0,width:112});
  handle.getBoundingClientRect=()=>({left:50,right:62,width:12});
  const doc=Object.assign(new Element(),{getElementById:id=>({slider,handle,fill})[id]});
  const exports={};
  runInNewContext(readFileSync("dist/plugin/live.js","utf8"),{document:doc,exports});
  let strength=51;
  const saved=[];
  const draw=exports.bindStrengthSlider("slider","handle","fill",()=>strength,value=>{strength=value;},()=>saved.push(strength));
  slider.handlers.pointerdown({button:0,pointerId:1,clientX:56,preventDefault(){}});
  for(const x of [60,64,66,71]){
    doc.handlers.pointermove({pointerId:1,clientX:x});
    draw(strength);
    assert.deepEqual(saved,[]);
    assert.equal(slider["aria-valuenow"],String(strength));
  }
  doc.handlers.pointerup({pointerId:1});
  slider.handlers.lostpointercapture({pointerId:1});
  assert.deepEqual(saved,[65]);
  slider.handlers.keydown({key:"End",preventDefault(){}});
  assert.deepEqual(saved,[65,100]);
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
  const document = Object.assign(new Element(),{getElementById:id=>elements[id],createElement:()=>new Element()});
  const exports = {};
  runInNewContext(readFileSync("dist/plugin/queue.js","utf8"),{document,exports,require:()=>panelPopups(document)});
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
  const modules = {"./host.js": require("../dist/plugin/host.js"), "./png-host.js": {}, "./region-thumbnails.js":require("../dist/plugin/region-thumbnails.js"),
    "./panel-button.js":panelButtons(document),"./popup-menu.js":panelPopups(document)}, exports = {};
  runInNewContext(readFileSync("dist/plugin/conditioning.js","utf8"), {document,exports,require: id => modules[id]});
  const box = {left:4,top:3,right:8,bottom:5};
  const layers = [7,11].map(id => ({id, name:"layer " + id, kind:"pixel",bounds:box}));
  const doc = {id:50,width:20,height:15,layers,activeLayers:[layers[0]]};
  const reads = [];
  const host = {app:{activeDocument:doc},core:{executeAsModal:fn=>fn()},imaging:{createImageDataFromBuffer(){},putPixels(){},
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
  const document = Object.assign(new Element(),{getElementById:id=>ids[id],createElement:tag=>new Element(tag)});
  const exports = {};
  const buttons = panelButtons(document);
  const popups=panelPopups(document,buttons);
  runInNewContext(readFileSync("dist/plugin/conditioning.js","utf8"), {document,exports,
    require:id=>id==="./panel-button.js"?buttons:id==="./popup-menu.js"?popups:require("../dist/plugin/"+id)});
  const doc = {id:91, layers:[{id:2,name:"Sketch"},{id:4,name:"Ink"}]};
  doc.activeLayers = [doc.layers[0]];
  const requests = [];
  const editor = new exports.ConditioningLayers({app:{documents:[doc],activeDocument:doc}}, (_,en)=>en,
    (...args)=>requests.push(args), assert.fail);
  editor.setDocument(doc.id);
  editor.setModes({reference:{label:"Reference"},scribble:{label:"Scribble"},canny_edge:{label:"Canny",supported:true,preprocessor:true}}, "en");
  ids.addControl.handlers.click();
  const row = () => ids.conditioning.children[0].children;
  const change = (field, value) => { field.value = value; field.handlers.change(); };
  assert.equal(row()[0].children[0].src,"assets/control-scribble-dark.png");
  row()[0].handlers.click();
  const canny=row()[1].children.find(item=>item["aria-label"]==="Canny");
  assert.equal(canny.children[0].src,"assets/control-canny_edge-dark.png");
  canny.handlers.click();
  row().flatMap(item=>item.children).find(item=>item.title === "Generate control layer from current image").handlers.click();
  const [id,mode,bind] = requests[0];
  assert.equal(id,91); assert.equal(mode,"canny_edge");
  doc.layers.unshift({id:8,name:"Canny result"});
  bind(8);
  assert.equal(row()[2].value,"8");
  row().flatMap(item=>item.children).find(item=>item.title === "Generate control layer from current image").handlers.click();
  change(row()[2],"4");
  requests[1][2](9);
  assert.equal(row()[2].value,"4");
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
