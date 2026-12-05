import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";

const dest = "dist/plugin";
await mkdir(dest + "/assets", { recursive: true });
for (const file of ["manifest.json", "index.html", "panel.css", "entry.js"]) {
  await copyFile("plugin/" + file, dest + "/" + file);
}
const python = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
execFileSync(existsSync(python) ? python : "python", ["-B", "scripts/build_icons.py"], {stdio: "inherit"});
await copyFile("LICENSE", dest + "/LICENSE");
await copyFile("reference/krita-ai-diffusion/ai_diffusion/language/zh-cn.json", dest + "/zh-cn.json");
await copyFile("NOTICE.md", dest + "/NOTICE.md");
