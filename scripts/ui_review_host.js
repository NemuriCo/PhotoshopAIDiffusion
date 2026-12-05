// Browser-only adapter for reviewing archived UXP panel layouts. This does not run Photoshop.
const sources = window.panelSources;
const modules = {};
const layer = {id: 1, name: "背景", kind: "pixel", bounds: {left:0,top:0,right:512,bottom:512}};
const doc = {id: 1, width:512, height:512, layers:[layer], activeLayers:[layer]};
const graphMetadata = {};
const host = {app:{version:"24.7", documents:[doc], activeDocument:doc},
  core:{executeAsModal:async callback=>callback({})},
  action:{batchPlay:async commands => commands.map(command=>command._target?.[0]?._property==="generatorSettings" ?
    (command._obj==="get"?{generatorSettings:graphMetadata}:Object.assign(graphMetadata,{[command.property]:command.to})) :
    command._obj==="get" ? {_obj:"error"} :
    window.reviewSelection ? {selection:window.reviewSelection} : {})}, imaging:{async getPixels(request){
      if (!window.reviewAnimation || request.layerID!==layer.id) throw Error("layout only");
      return {sourceBounds:layer.bounds,imageData:{width:512,height:512,components:4,componentSize:8,
        getData:async()=>new Uint8Array(512*512*4),dispose(){}}};
    },
    createImageDataFromBuffer(){throw Error("layout only");}, putPixels(){throw Error("layout only");}}};
window.require = function require(name) {
  if (name === "photoshop") return host;
  if (name === "uxp") return {host:{version:"24.7",uiLocale:"zh_CN"}};
  const key = name.replace(/^\.\//,"");
  if (key.endsWith(".json")) return JSON.parse(sources[key]);
  const file = key.endsWith(".js") ? key : key + ".js";
  if (!modules[file]) {
    if (!(file in sources)) throw Error("Missing package module " + file);
    const exports = {}; modules[file] = exports;
    new Function("require","exports",sources[file])(require,exports);
  }
  return modules[file];
};
window.fetch = async (url, init = {}) => {
  const path = new URL(url).pathname, method = init.method || "GET";
  const key = method + " " + path;
  if(window.reviewHistoryIds){
    const response=reviewHistoryResponse(path,method,window.historyFixture,init.body,window.reviewHistoryIds);
    if(response)return response;
  }
  if (key==="POST /animation/preview" && window.reviewAnimation) {
    // Encode the layout fixture's transparent target layer just as the Bridge encodes host pixels.
    const canvas=document.createElement("canvas");canvas.width=canvas.height=512;
    canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(init.body),512,512),0,0);
    return new Response(await new Promise(resolve=>canvas.toBlob(resolve,"image/png")));
  }
  if (!(key in window.panelResponses)) throw Error("Layout capture disallows " + key);
  return new Response(JSON.stringify(window.panelResponses[key]),{headers:{"Content-Type":"application/json"}});
};
// UXP select.value follows its value attribute. Chromium's HTMLSelectElement does not.
const setAttribute = HTMLSelectElement.prototype.setAttribute;
HTMLSelectElement.prototype.setAttribute = function(name,value) {
  setAttribute.call(this,name,value);
  if (name === "value") this.value = value;
};
class Slider extends HTMLElement {
  get value() { return this.getAttribute("value"); }
  set value(v) { this.setAttribute("value",v); }
  connectedCallback() {
    const range = document.createElement("input"); range.type = "range";
    for (const key of ["min","max","step","value"]) if (this.hasAttribute(key)) range.setAttribute(key,this.getAttribute(key));
    range.style.width = "100%"; this.appendChild(range);
  }
}
customElements.define("sp-slider",Slider);
customElements.define("sp-progressbar",class extends HTMLElement {});
