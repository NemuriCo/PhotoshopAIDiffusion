const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { setTimeout: wait } = require("node:timers/promises");

// Event and HTTP contract tests on the built panel. Photoshop rendering is a separate check.
class Element {
  constructor() { this.handlers = {}; this.style = {}; this.children = []; this.value = ""; }
  set innerHTML(value) { assert.equal(value, ""); this.children = []; this.value = ""; }
  appendChild(child) { this.children.push(child); }
  addEventListener(event, fn) { this.handlers[event] = fn; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
}
test("offline startup, reconnect and style changes work without requesting PNG folder access", async () => {
  const html = readFileSync("dist/plugin/index.html", "utf8");
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  const document = Object.assign(new Element(), {
    getElementById: id => elements[id], createElement: () => new Element()
  });
  const host = {app: {version: "24.7", documents: {length: 0}}, action: {}};
  const catalog = {models: ["a", "b"], loras: [], styles: [
    {id: "one", name: "One", sampler: "euler", scheduler: "normal", steps: 10, cfg: 4},
    {id: "two", name: "Two", sampler: "dpmpp_2m", scheduler: "karras", steps: 20, cfg: 7}
  ]};
  const calls = [];
  let offline = true;
  async function fetch(url) {
    const path = new URL(url).pathname; calls.push(path);
    if (offline) throw Error("ECONNREFUSED");
    const data = {"/health": {exchange: "folder"}, "/connect": catalog, "/jobs": {ids: []}}[path];
    assert.ok(data);
    return { ok: true, json: async () => data };
  }
  const styleEditor = {};
  runInNewContext(readFileSync("dist/plugin/style-editor.js", "utf8"), {document, exports: styleEditor});
  const modules = {
    "photoshop": host, "uxp": {host: {version: "24.7", uiLocale: "en_US"}},
    "./zh-cn.json": {translations: {}}, "./host.js": require("../dist/plugin/host.js"),
    "./png-host.js": {chooseExchange: () => assert.fail("PNG access requested during connection")},
    "./style-editor.js": styleEditor
  };
  runInNewContext(readFileSync("dist/plugin/panel.js", "utf8"), {
    require: id => modules[id], exports: {}, document, fetch, setTimeout, clearTimeout, console
  });
  await wait(0);
  assert.match(elements.status.textContent, /ECONNREFUSED/);
  assert.equal(elements.connect.disabled, false);
  assert.equal(elements.style.disabled, true);
  elements.lang.value = "zh";
  elements.lang.handlers.change();
  assert.equal(elements.connect.textContent, "连接");
  offline = false;
  await elements.connect.handlers.click();
  assert.deepEqual(calls, ["/health", "/health", "/connect", "/jobs"]);
  assert.deepEqual(elements.style.children.map(o => o.value), ["one", "two"]);
  assert.match(elements.sampling.textContent, /euler/);
  elements.style.value = "two";
  elements.style.handlers.change();
  assert.match(elements.sampling.textContent, /dpmpp_2m.*20.*CFG 7/);
  assert.equal(elements.generate.disabled, true); // no host document
});
