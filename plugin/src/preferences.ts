type Value = string | number | boolean | string[];
type Values = Record<string, Value>;
type Translate = (zh: string, en: string) => string;
type Api = (path: string, method?: string, body?: string) => Promise<Response>;
type Field = readonly [string, string, string, true | readonly [number, number, number, string?] | readonly (readonly [string, string, string])[] | "tags"];
type Missing = {id:string;name:string;label?:string;files:string[];aliases:string[]};
type ModelReport = {
  comfyVersion?:string;
  device:{name:string;type:string;vram:number};
  families:{id:string;name:string;missing:Missing[]}[];
  missingNodes:{name:string;folder:string;nodes:string[]}[];
  styles:{id:string;name:string;checkpoint:string|null;candidates?:string[];missingLoras?:string[];
    missingModels?:Missing[];features?:Record<string,boolean>}[];
  capabilities:Record<string,boolean>;
  translation:{node:boolean;available:boolean;dependency:string;languagePack:string};
};
const toggle = true;
const apply = [["layer","新建图层置于最上方","New layer on top"],["layer_active","新建图层置于当前图层上方","New layer above active"],
  ["replace","修改当前图层","Modify active layer"]] as const;
const regionApply = [["layer_group","图层组","Layer group"],["transparency_mask","图层组 + 蒙版","Layer group + mask"],
  ["replace","修改区域图层","Modify region layers"],["no_hide","图层组（不隐藏）","Layer group (don't hide)"],
  ["none","不更新区域","Do not update regions"]] as const;
const fields: Record<string, readonly Field[]> = {
  stylePreferences: [["show_builtin_styles","显示预安装样式","Show pre-installed styles",toggle]],
  diffusionPreferences: [
    ["selection_feather","选区向外羽化","Selection Feather",[0,25,1,"%"]],
    ["selection_blend","选区向内透明混合","Selection Blend",[0,100,1,"px"]],
    ["selection_padding","选区填充","Selection Padding",[0,25,1,"%"]],
    ["color_match","颜色匹配","Color Match",toggle],
    ["nsfw_filter","NSFW(敏感) 过滤器","NSFW Filter",[
      ["0","禁用","Disabled"],["0.65","基本","Basic"],["0.8","严格","Strict"]]],
  ],
  interfacePreferences: [
    ["language","语言 (language)","Language",[["zh-cn","简体中文","简体中文"],["en","English","English"]]],
    ["prompt_translation","提示词翻译","Prompt Translation",[["","禁用","Disabled"],["zh","中文","Chinese"]]],
    ["prompt_line_count","提示词行数","Prompt Line Count",[1,40,1]],
    ["prompt_line_count_live","提示词行数（实时）","Prompt Line Count (Live)",[1,40,1]],
    ["show_negative_prompt","负面提示词","Negative Prompt",toggle],
    ["show_steps","显示步数","Show Steps",toggle],
    ["recent_styles_count","最近使用风格","Recent Styles",[0,10,1]],
    ["tag_files","标签自动补全","Tag Auto-Completion","tags"],
    ["generation_finished_action","生成完成","Finished Generation",
      [["none","无操作","Do Nothing"],["preview","预览","Preview"],["apply","应用","Apply"]]],
    ["apply_behavior","应用行为","Apply Behavior",apply],
    ["apply_region_behavior","区域应用行为","Apply Region Behavior",regionApply],
    ["apply_behavior_live","应用行为（实时）","Apply Behavior (Live)",apply],
    ["apply_region_behavior_live","区域应用行为（实时）","Apply Region Behavior (Live)",regionApply],
    ["new_seed_after_apply","实时：应用后刷新种子值","Live: New Seed after Apply",toggle],
    ["save_image_format","保存图像格式","Save Image Format",[["png_small","PNG","PNG"],["png","PNG（快速）","PNG (fast)"],
      ["webp","WebP","WebP"],["webp_lossless","WebP（无损）","WebP (lossless)"],["jpeg","JPEG","JPEG"]]],
    ["save_image_metadata","保存图像元数据","Save Image Metadata",toggle],
    ["debug_dump_workflow","转储工作流","Write latest ComfyUI prompt to the log folder for test & debug",toggle],
  ],
  performancePreferences: [
    ["history_size","工作历史记录大小","Active History Size",[5,20000,5,"MB"]],
    ["history_storage","存储历史内存限制","Stored History Size",[0,2000,1,"MB"]],
    ["performance_preset","性能预设","Performance Preset",[["auto","自动","Automatic"],["cpu","CPU","CPU"],["low","低显存","GPU low (up to 6GB)"],
      ["medium","中等显存","GPU medium (6GB to 12GB)"],["high","高显存","GPU high (more than 12GB)"],["custom","自定义","Custom"]]],
    ["batch_size","最大批量尺寸","Maximum Batch Size",[1,16,1]],
    ["resolution_multiplier","分辨率倍增器","Resolution Multiplier",[0.3,1.5,0.1,"×"]],
    ["max_pixel_count","最大像素量","Maximum Pixel Count",[1,99,1,"MP"]],
    ["tiled_vae","分块 VAE","Tiled VAE",toggle],
    ["dynamic_caching","动态缓存","Dynamic Caching",toggle],
    ["multi_threading","多线程","Multi-Threading",toggle],
  ],
};
const byId = (id:string) => document.getElementById(id) as HTMLElement;
const presetValues = new Set(["batch_size","resolution_multiplier","max_pixel_count","tiled_vae"]);
const descriptions: Record<string, [string,string]> = {
  selection_feather:["按选区大小的百分比向外扩展","Expand outward as a percentage of the selection size"],
  selection_blend:["生成图像的透明混合过渡区域","Width of the transparency transition in the result"],
  selection_padding:["选择区域周围的最小额外填充","Minimum additional padding around the selection"],
  color_match:["将生成图像边缘的颜色和亮度与现有内容匹配。需要选区。","Match colors and brightness at the edges of the selection"],
  nsfw_filter:["尝试过滤含有露骨内容的图像","Attempt to filter images with explicit content"],
  prompt_translation:["将选定语言的文本提示词翻译成英语","Translate prompts in the selected language to English"],
  generation_finished_action:["图像生成任务完成后要执行的操作","Action to perform when generation finishes"],
  history_size:["用于储存历史生成图像的内存上限","Memory limit for generated images in the session history"],
  history_storage:["写入每个 PSD 文件的生成历史大小上限","Maximum size of generation history embedded in each PSD"],
  batch_size:["一次生成多张图片时使用的最大批量","Maximum number of images in one generation batch"],
  resolution_multiplier:["调整生成时的采样分辨率","Scale the resolution used for sampling"],
  max_pixel_count:["生成时的采样分辨率上限，单位为百万像素","Maximum sampling resolution in megapixels"],
  tiled_vae:["通过以较小图块处理图像来节省显存","Process smaller image tiles to reduce VRAM usage"],
  dynamic_caching:["复用部分采样计算以加速生成","Reuse sampler computations to speed up generation"],
};

function option(value:string, label:string) {
  const el = document.createElement("option");
  el.setAttribute("value",value);
  el.textContent = label;
  return el;
}

function resourceLabel(item:Missing) {
  return item.label ?? item.name.replace(/^(.+) '([^']+)' for .+$/, "$1 $2");
}

export class PanelPreferences {
  private values: Values = {};
  private defaults: Values = {};
  private draft: Values = {};
  private baseline: Values = {};
  private tags: string[] = [];
  private report?: ModelReport;
  private opened = false;
  ready = false;
  available = false;

  constructor(private api:Api, private tr:Translate,
    private changed:(values:Values, manual:boolean, historyBytes?:number)=>void) {}

  value<T extends Value>(key:string, fallback:T):T {
    return (this.values[key] ?? fallback) as T;
  }

  async load() {
    const data = await (await this.api("/preferences")).json() as {values:Values;defaults:Values;tags?:string[];historyBytes?:number};
    this.values = data.values;
    this.defaults = data.defaults;
    this.tags = data.tags || [];
    if (!this.ready) this.draft = this.baseline = {...this.values};
    this.ready = true;
    this.available = true;
    this.changed(this.values,false,data.historyBytes);
    if (this.opened) this.render();
  }

  unavailable() {
    if (!this.available) return;
    this.available = false;
    if (this.opened) this.render();
  }

  open() {
    this.opened = true;
    this.baseline = {...this.values};
    this.draft = {...this.values};
    this.render();
  }

  close() {
    this.opened = false;
  }

  restore() {
    if (!this.available) return;
    this.draft = {...this.defaults};
    this.render();
  }

  async save() {
    const changes = Object.fromEntries(Object.entries(this.draft).filter(([key,value]) =>
      JSON.stringify(value) !== JSON.stringify(this.baseline[key])));
    if (!Object.keys(changes).length) return;
    if (!this.available) throw new Error(this.tr("请启动 Bridge 后再保存设置。","Start Bridge before saving settings."));
    const data = await (await this.api("/preferences","PUT",JSON.stringify(changes))).json() as {values:Values;historyBytes?:number};
    this.values = data.values;
    this.changed(this.values,true,data.historyBytes);
  }

  async detect(refresh = false) {
    this.report = await (await this.api("/model-report" + (refresh ? "?refresh=1" : ""))).json() as ModelReport;
    this.renderReport();
    if (this.opened) this.render();
  }

  diagnosticText() {
    if (!this.report) return "";
    return [
      ...this.workloadReport(this.report).flatMap(({heading, rows}) =>
        [heading, ...rows.map(([name, status]) => "• " + (name ? name + ": " : "") + status)]),
      "",
      ...this.diagnosticDetails(this.report),
    ].join("\n");
  }

  get hasModelReport() {
    return this.report !== undefined;
  }

  comfyVersion() {
    return this.report?.comfyVersion;
  }

  private render() {
    for (const [section, group] of Object.entries(fields)) {
      const target = byId(section);
      target.innerHTML = "";
      for (const [key, zh, en, spec] of group) {
        const row = document.createElement("label");
        row.className = "preferenceRow";
        const caption = document.createElement("span");
        const title = document.createElement("span");
        title.textContent = this.tr(zh,en);
        caption.appendChild(title);
        const description = descriptions[key];
        const supported = this.report?.capabilities[key] !== false;
        if (description || !supported) {
          const help = document.createElement("span");
          help.className = "preferenceDescription";
          help.textContent = supported ? this.tr(...description!) :
            this.tr("当前 ComfyUI 缺少此功能所需的节点","The required node is missing in ComfyUI");
          caption.appendChild(help);
        }
        row.appendChild(caption);
        if (spec === "tags") {
          const tags = document.createElement("div");
          if (!this.tags.length)
            tags.textContent = this.ready ? this.tr("未找到词库","No tag files") : "—";
          for (const name of this.tags) {
            const entry = document.createElement("label"), box = document.createElement("input");
            box.setAttribute("type","checkbox");
            box.checked = (this.draft[key] as string[] | undefined)?.includes(name) ?? false;
            box.disabled = !this.available;
            box.addEventListener("change", () => {
              const selected = new Set(this.draft[key] as string[]);
              if (box.checked) selected.add(name); else selected.delete(name);
              this.draft[key] = [...selected];
            });
            entry.appendChild(box);
            const text = document.createElement("span");
            text.textContent = name;
            entry.appendChild(text);
            tags.appendChild(entry);
          }
          row.appendChild(tags);
        } else if (spec === true || typeof spec[0] === "number") {
          const input = document.createElement("input");
          input.disabled = !this.available || !supported;
          const current = this.draft[key];
          if (spec === true) {
            input.setAttribute("type","checkbox");
            input.checked = current === true;
            input.addEventListener("change", () => {
              this.draft[key] = input.checked;
              if (presetValues.has(key)) this.chooseCustomPreset();
            });
          } else {
            const [min,max,step,unit] = spec as readonly [number,number,number,string?];
            input.setAttribute("type","number");
            input.setAttribute("min",String(min));
            input.setAttribute("max",String(max));
            input.setAttribute("step",String(step));
            input.value = current === undefined ? "" : String(current);
            if (unit) title.textContent += " · " + unit;
            input.addEventListener("input", () => {
              this.draft[key] = input.value === "" ? NaN : Number(input.value);
              if (presetValues.has(key)) this.chooseCustomPreset();
            });
          }
          row.appendChild(input);
        } else {
          const input = document.createElement("select");
          if (key === "performance_preset") input.setAttribute("id","performancePresetPreference");
          const current = String(this.draft[key] ?? "");
          if (this.draft[key] === undefined) input.appendChild(option("","—"));
          for (const [value,zh,en] of spec as readonly (readonly [string,string,string])[]) {
            const item = option(value,this.tr(zh,en));
            if (value === current) item.setAttribute("selected","");
            input.appendChild(item);
          }
          input.value = current;
          input.disabled = !this.available || !supported;
          input.addEventListener("change", () => {
            this.draft[key] = typeof this.values[key] === "number" ? Number(input.value) : input.value;
            if (key === "performance_preset" && input.value !== "custom") {
              for (const field of presetValues) this.draft[field] = this.baseline[field]!;
              this.render();
            }
          });
          row.appendChild(input);
        }
        target.appendChild(row);
      }
    }
  }

  private chooseCustomPreset() {
    this.draft.performance_preset = "custom";
    const select = byId("performancePresetPreference") as HTMLSelectElement;
    select.value = "custom";
  }

  private renderReport() {
    const report = this.report;
    if (!report) return;
    const result = byId("modelReport");
    result.innerHTML = "";
    for (const {heading, rows} of this.workloadReport(report)) {
      const title = document.createElement("div");
      title.className = "modelWorkloadHeading";
      title.textContent = heading;
      const list = document.createElement("div");
      list.className = "modelWorkloadList";
      list.setAttribute("role", "list");
      for (const [name, status] of rows) {
        const row = document.createElement("div");
        row.className = "modelWorkload";
        row.setAttribute("role", "listitem");
        const caption = document.createElement("span");
        caption.textContent = "• ";
        row.appendChild(caption);
        if (name) {
          const familyName = document.createElement("strong");
          familyName.textContent = name + ": ";
          row.appendChild(familyName);
        }
        const text = document.createElement("span");
        text.textContent = status;
        row.appendChild(text);
        list.appendChild(row);
      }
      result.appendChild(title);
      result.appendChild(list);
    }
  }

  private workloadReport(report:ModelReport) {
    const sections: {heading:string;rows:[name:string, status:string][]}[] = [];
    const common = new Map<string, Missing>();
    for (const {missing} of report.families) {
      for (const item of missing) {
        if (item.id.endsWith("-all")) common.set(item.id, item);
      }
    }
    if (common.size) {
      sections.push({
        heading: this.tr("缺少通用模型（必需）：", "Missing common models (required):"),
        rows: Array.from(common.values(), item => ["", resourceLabel(item)]),
      });
    }
    sections.push({
      heading: this.tr("检测到以下基础模型的工作负载：", "Detected workloads for the following base models:"),
      rows: report.families.map(({name, missing}) => {
        if (!missing.length) return [name, this.tr("支持", "supported")];
        const names = missing.filter(item => !common.has(item.id)).map(resourceLabel);
        return [name, names.length ? this.tr("缺失", "missing") + " " + names.join(", ")
          : this.tr("找到的模型", "models found")];
      }),
    });
    return sections;
  }

  private diagnosticDetails(report:ModelReport) {
    const lines = [report.device.name + " · " + report.device.vram + " GB"];
    const translation = report.translation;
    lines.push(this.tr("中文提示词翻译","Chinese Prompt Translation") + " · " +
      (translation.available ? (translation.languagePack==="verified" ? this.tr("语言包已验证","Language pack verified") :
        this.tr("可用，点「查看译文」验证语言包","Available; View Translation verifies the language pack"))
        : translation.node ? this.tr("请检查 Argos 依赖和中文语言包","Check Argos and the Chinese language pack")
          : this.tr("缺少 ETN_Translate 节点","Missing ETN_Translate")));
    for (const node of report.missingNodes) lines.push(node.name + " · " + node.nodes.join(", "));
    for (const family of report.families) {
      if (!family.missing.length) continue;
      lines.push(family.name);
      for (const item of family.missing) {
        lines.push(item.name +
          (item.files.length ? "\n" + item.files.join("\n") : item.aliases.length ? " · " + item.aliases.join(", ") : ""));
      }
    }
    const labels = {generate:"生成", inpaint:"局部填充", control:"控制层", upscale:"放大", live:"实时", translate:"提示词翻译"};
    for (const style of report.styles) {
      if (!style.checkpoint) {
        lines.push(style.name + " · " + this.tr("未找到 checkpoint","Missing checkpoint") +
          (style.candidates?.length ? "\n" + style.candidates.join(", ") : ""));
        continue;
      }
      const missing = Object.entries(style.features || {}).filter(([, value]) => !value)
        .map(([key]) => this.tr(labels[key as keyof typeof labels] || key,key));
      lines.push(style.name + " · " + style.checkpoint + (style.missingLoras?.length ? "\nLoRA · " + style.missingLoras.join(", ") : "") +
        (style.missingModels?.length ? "\n" + style.missingModels.map(item=>item.name).join("、") : "") +
        (missing.length ? "\n" + this.tr("不可用","Unavailable") + " · " + missing.join("、") : ""));
    }
    return lines;
  }
}
