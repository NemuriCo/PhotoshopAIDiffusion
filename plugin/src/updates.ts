const project = "NemuriCo/PhotoshopAIDiffusion";
const endpoint = "https://api.github.com/repos/" + project + "/releases/latest";
const feed = "https://raw.githubusercontent.com/" + project + "/stable/update.json";
const releasesPage = "https://github.com/" + project + "/releases/latest";
const day = 86_400_000;
const key = "aiDiffusion.updates.v1";
type Release = {version: string; notes: string};

function parts(version: string) {
  if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version))
    throw Error("Invalid version");
  return version.split(".").map(Number);
}
function newer(version: string, installed: string) {
  const local = parts(installed);
  for (const [index, value] of parts(version).entries()) {
    if (value !== local[index]) return value > local[index]!;
  }
  return false;
}
function asset(version: string) {
  parts(version);
  return "AI-Diffusion-" + version + ".ccx";
}
// Build the destination locally. Never launch a URL supplied by release notes or storage.
function download(version: string) {
  return "https://github.com/" + project + "/releases/download/v" + version + "/" + asset(version);
}
async function fromFeed(): Promise<Release> {
  const response = await fetch(feed);
  if (!response.ok) throw Error("HTTP " + response.status);
  const data = await response.json();
  if (typeof data?.version !== "string" || typeof data.changelog !== "string" ||
      data.download !== asset(data.version)) throw Error("Invalid update manifest");
  return {version:data.version, notes:data.changelog.trim().slice(0,1200)};
}

async function fromApi(): Promise<Release> {
  const response = await fetch(endpoint, {headers: {Accept:"application/vnd.github+json", "User-Agent":"PhotoshopAIDiffusion"}});
  if (!response.ok) throw Error("HTTP " + response.status);
  const data = await response.json();
  if (data.draft !== false || data.prerelease !== false || typeof data.tag_name !== "string" ||
      !data.tag_name.startsWith("v")) throw Error("Expected a stable release");
  const version = data.tag_name.slice(1);
  const name = asset(version);
  if (!Array.isArray(data.assets) || !data.assets.some((a: any) =>
    a?.name === name && a.state === "uploaded" && a.size > 0 && a.browser_download_url === download(version)))
    throw Error("Missing CCX");
  return {version, notes: typeof data.body === "string" ? data.body.trim().slice(0, 1200) : ""};
}

async function timed(request:()=>Promise<Release>): Promise<Release> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request(), new Promise<never>((_,reject)=>{
      timer = setTimeout(()=>reject(Error("Timeout")),5000);
    })]);
  } finally { clearTimeout(timer); }
}

async function latest(): Promise<Release> {
  try { return await timed(fromFeed); }
  catch { return timed(fromApi); }
}

export function bindUpdates(installed: string, tr: (zh:string,en:string)=>string,
                            show: ()=>void, open: (url:string,label:string)=>Promise<void>) {
  const el = (id:string) => document.getElementById(id)!;
  const auto = el("autoUpdateCheck") as HTMLInputElement;
  let release: Release | undefined, last = 0, enabled = true;
  let checking = false, failed = false, storageError = false;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "{}");
    enabled = saved.enabled !== false;
    if (saved.feed === feed && Number.isFinite(saved.last) && saved.last <= Date.now()) last = saved.last;
    if (typeof saved.release?.notes === "string" && typeof saved.release.version === "string") {
      parts(saved.release.version);
      release = saved.release;
    }
  } catch { last = 0; } // Invalid cache or storage unavailable. Use session state.
  function save() {
    try {
      localStorage.setItem(key,JSON.stringify({enabled,last,release,feed}));
      storageError = false;
    } catch { storageError = true; }
  }
  function available() {
    return release && newer(release.version, installed) ? release : undefined;
  }
  function render() {
    const update = available();
    auto.checked = enabled;
    el("autoUpdateLabel").textContent = tr("启动时自动检查更新（每天一次）","Check for updates at startup (once a day)");
    el("checkUpdate").textContent = checking ? tr("正在检查…","Checking…") : tr("检查更新","Check for Updates");
    el("checkUpdate").setAttribute("aria-disabled",String(checking));
    el("downloadUpdate").textContent = tr("下载更新","Download Update");
    el("downloadUpdate").style.display = update ? "flex" : "none";
    el("openReleases").textContent = tr("前往发布页面","View Releases");
    el("openReleases").style.display = failed ? "flex" : "none";
    el("updateBanner").style.display = update ? "flex" : "none";
    el("updateBanner").textContent = update ? tr("发现新版本 ","Update available ") + update.version + tr(" · 查看详情"," · Details") : "";
    el("updateInfo").textContent = "AI Diffusion " + installed + (update ? "  →  " + update.version :
      release && !failed ? tr(" · 已是最新版本"," · Up to date") : "");
    el("updateNotes").textContent = update ? update.notes + "\n" +
      tr("下载后双击 CCX 安装，再重启 Photoshop。","Double-click the downloaded CCX, then restart Photoshop.") : "";
    el("updateNotes").style.display = update ? "block" : "none";
    el("updateError").textContent = storageError ? tr("无法保存更新设置，仅本次生效。","Update preferences only apply to this session.") :
      failed ? tr("无法获取正式版信息，请稍后重试。","Could not check for a stable release. Try again later.") : "";
  }
  async function check(user: boolean) {
    if (checking || (!user && (!enabled || Date.now() - last < day))) return;
    checking = true;
    failed = false;
    last = Date.now();
    save();
    render();
    try {
      const result = await latest();
      if (user || enabled) { release = result; save(); }
    } catch {
      failed = user;
      if (!available()) { release = undefined; save(); }
    } finally { checking = false; render(); }
  }
  auto.addEventListener("change",()=>{
    enabled = auto.checked;
    save();
    render();
    if (enabled) void check(false);
  });
  el("checkUpdate").addEventListener("click",()=>check(true));
  el("updateBanner").addEventListener("click",show);
  el("openReleases").addEventListener("click",()=>open(releasesPage,el("openReleases").textContent || ""));
  el("downloadUpdate").addEventListener("click",async()=>{
    const update = available();
    if (update) await open(download(update.version),el("downloadUpdate").textContent || "");
  });
  return {render, startup:()=>check(false)};
}
