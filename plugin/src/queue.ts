import {PopupMenu} from "./popup-menu.js";

type Translate = (zh: string, en: string) => string;
type Policy = "back" | "front" | "replace";
type Settings = {batches: number; fixed: boolean; seed: number; resolution: number; customResolution?: boolean; policy: Policy};
export type QueueItem = {id: string; state: string; frame: {id: number}};
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const randomSeed = () => Math.floor(Math.random() * 2**32);

export class QueueOptions {
  private documents = new Map<number, Settings>();
  private documentId?: number;
  private locale = "";
  private popup = new PopupMenu(input("queueToggle"),input("queueOptions"),
    {anchor:input("queueToggleFace"),minWidth:285,form:true,alignRight:true});
  constructor(private tr: Translate, private cancel: (scope: string) => void) {
    for (const [id, scope] of [["cancelActive","running"],["cancelQueued","queued"],["cancelAll","all"]] as const)
      input(id).addEventListener("click", () => this.cancel(scope));
    const update = (setting?: string) => {
      const settings = this.documents.get(this.documentId!);
      if (!settings) return;
      const seed = Number(input("seed").value);
      if (input("seed").value.trim() && Number.isInteger(seed) && seed >= 0 && seed < 2**32) settings.seed = seed;
      settings.batches = Math.round(Number(input("batches").value));
      settings.resolution = Number(input("resolution").value)/10;
      if (setting==="resolution") settings.customResolution = true;
      settings.fixed = input("fixedSeed").checked;
      settings.policy = input("enqueue").value as Policy;
      this.write(settings);
    };
    for (const id of ["fixedSeed","seed","batches","resolution","enqueue"]) input(id).addEventListener("change", () => update(id));
    input("randomSeed").addEventListener("click", () => { input("seed").value = String(randomSeed()); update(); });
  }
  private write(s: Settings) {
    input("seed").value = String(s.seed);
    input("fixedSeed").checked = s.fixed;
    input("seed").disabled = input("randomSeed").disabled = !s.fixed;
    input("batches").value = String(s.batches); input("batchCount").textContent = String(s.batches);
    input("resolution").value = String(Math.round(s.resolution*10));
    input("resolutionValue").textContent = s.resolution.toFixed(1) + "×";
    input("enqueue").setAttribute("value", s.policy);
  }
  refresh(id: number | undefined, locale: string, supportsBatch: boolean, all: QueueItem[], resolution = 1) {
    const tr = this.tr;
    if (locale !== this.locale) {
      for (const [element,zh,en] of [
        ["batchLabel","批次数","Batches"],["seedLabel","种子","Seed"],["fixedLabel","固定","Fixed"],["resolutionLabel","分辨率","Resolution"],
        ["enqueueLabel","加入队列","Enqueue"],["cancelLabel","取消","Cancel"],["cancelActive","执行中","Active"],
        ["cancelQueued","排队中","Queued"],["cancelAll","全部","All"]
      ] as const) input(element).textContent = tr(zh,en);
      input("randomSeed").title = tr("随机种子","Randomize seed");
      const menu = input("enqueue"); menu.innerHTML = "";
      for (const [value,zh,en] of [["back","队尾","at the Back"],["front","队首","in Front (new jobs first)"],["replace","替换排队任务","Replace Queue"]]) {
        const option = document.createElement("option"); option.setAttribute("value",value!);
        option.textContent = tr(zh!,en!); menu.appendChild(option);
      }
    }
    if (id !== undefined) {
      if (!this.documents.has(id)) this.documents.set(id,{batches:1,fixed:false,seed:randomSeed(),resolution,policy:"back"});
      const settings = this.documents.get(id)!;
      const defaultChanged = !settings.customResolution && settings.resolution!==resolution;
      if (defaultChanged) settings.resolution = resolution;
      if (defaultChanged || id!==this.documentId || this.locale!==locale) this.write(settings);
    }
    if (id!==this.documentId) this.popup.close();
    this.documentId = id; this.locale = locale;
    input("queueToggle").disabled = !id;
    input("batchRow").style.display = supportsBatch ? "flex" : "none";
    const local = all.filter(item => item.frame.id === id);
    const running = local.some(item => item.state === "running");
    const queued = local.some(item => item.state === "queued");
    const count = local.filter(item=>item.state==="queued").length;
    const hint = [running ? tr("正在生成图像。","Generating image.") : "",
      queued ? tr("{count} 个任务排队中。","{count} jobs queued.").replace("{count}",String(count)) : "",
      running || queued ? tr("点击取消。","Click to cancel.") : tr("空闲","Idle.")].filter(Boolean).join(" ");
    input("queueToggle").title = hint;
    input("queueCount").textContent = String(local.length);
    input("queueCounts").textContent = tr("任务数","Jobs") + "　" + tr("当前文档:","Document:") + " " + local.length + " · " + tr("总计:","Total:") + " " + all.length;
    const icon = input("queueIcon"), src = "assets/queue-" + (running ? "active" : queued ? "waiting" : "inactive") + "-dark.png";
    if (icon.getAttribute("src") !== src) icon.setAttribute("src", src);
    input("cancelActive").disabled = !running; input("cancelQueued").disabled = !queued; input("cancelAll").disabled = !local.length;
  }
  settings(id: number, supportsBatch: boolean, all: QueueItem[]) {
    const s = this.documents.get(id);
    if (!s) throw new Error("Source document changed");
    return {document:id, batches:supportsBatch ? s.batches : 1, seed:s.fixed ? s.seed : undefined,
      resolution:s.resolution, front:s.policy === "front", replace:s.policy === "replace" ?
        all.filter(j=>j.frame.id === id && j.state === "queued").map(j=>j.id) : []};
  }
  liveSeed(id:number, value?:number) {
    const s = this.documents.get(id);
    if (!s) throw new Error("源文档已切换");
    if (value !== undefined && Number.isInteger(value) && value >= 0 && value < 2**32) {
      s.seed=value;
      if (this.documentId===id) this.write(s);
    }
    return s.seed;
  }
  useFixedSeed(id:number,seed:number){
    this.liveSeed(id,seed);
    const settings=this.documents.get(id)!;
    settings.fixed=true;
    if(id===this.documentId)this.write(settings);
  }
}
