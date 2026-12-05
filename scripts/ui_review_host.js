// Browser-only adapter for reviewing archived UXP panel layouts. This does not run Photoshop.
const sources = window.panelSources;
const modules = {};
const layer = {id: 1, name: "背景", kind: "pixel", bounds: {left:0,top:0,right:512,bottom:512}};
const doc = {id: 1, width:512, height:512, layers:[layer], activeLayers:[layer]};
const host = {app:{version:"24.7", documents:[doc], activeDocument:doc},
  action:{batchPlay:async () => [window.reviewSelection ? {selection:window.reviewSelection} : {}]}, imaging:{getPixels(){throw Error("layout only");},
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
