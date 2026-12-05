import { copyFile, mkdir, readdir } from "node:fs/promises";

const dest = "dist/plugin";
await mkdir(dest + "/assets", { recursive: true });
for (const file of ["manifest.json", "index.html", "panel.css", "entry.js"]) {
  await copyFile("plugin/" + file, dest + "/" + file);
}
const icons = "reference/krita-ai-diffusion/ai_diffusion/icons/";
const architectures = (await readdir(icons)).filter(name => /^sd-version-[a-z0-9-]+-dark\.svg$/.test(name));
for (const icon of [...architectures, "warning-dark.svg", "generate-dark.svg", "apply-dark.svg", "discard-dark.svg", "settings-dark.svg",
  "queue-inactive-dark.svg", "queue-active-dark.svg", "queue-waiting-dark.svg", "random-dark.svg", "control-add-dark.svg", "region-add-dark.svg",
  "play-dark.svg", "pause-dark.svg", "record-dark.svg", "record-active-dark.svg", "apply-layer-dark.svg", "workspace-live-dark.svg", "workspace-generation-dark.svg", "workspace-upscaling-dark.svg",
  "edit-dark.svg", "refine-dark.svg", "inpaint-automatic-dark.svg", "inpaint-fill-dark.svg", "inpaint-expand-dark.svg", "inpaint-add_object-dark.svg", "inpaint-remove_object-dark.svg", "inpaint-replace_background-dark.svg", "inpaint-custom-dark.svg"]) {
  await copyFile(icons + icon, dest + "/assets/" + icon);
}
await copyFile("LICENSE", dest + "/LICENSE");
await copyFile("reference/krita-ai-diffusion/ai_diffusion/language/zh-cn.json", dest + "/zh-cn.json");
await copyFile("NOTICE.md", dest + "/NOTICE.md");
