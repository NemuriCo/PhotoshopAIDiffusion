import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { relative } from "node:path";

const dest = "dist/plugin";
await mkdir(dest, { recursive: true });
if (relative(dest, await realpath(dest))) throw new Error("Plugin build must remain in the project directory");
await mkdir(dest + "/assets", { recursive: true });
const textFiles = {
  "manifest.json": "plugin/manifest.json", "index.html": "plugin/index.html", "panel.css": "plugin/panel.css",
  "entry.js": "plugin/entry.js", "LICENSE": "LICENSE", "NOTICE.md": "NOTICE.md",
  "zh-cn.json": "reference/krita-ai-diffusion/ai_diffusion/language/zh-cn.json",
};
for (const [file, source] of Object.entries(textFiles)) {
  const contents = await readFile(source, "utf8");
  await writeFile(dest + "/" + file, contents.replace(/\r\n/g, "\n"), "utf8");
}
await rm(dest + "/bridge-launcher.json", {force: true});
const python = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
execFileSync(existsSync(python) ? python : "python", ["-B", "scripts/build_icons.py"], {stdio: "inherit"});
