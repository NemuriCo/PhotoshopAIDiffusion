import {createPanelButton} from "./panel-button.js";
type Lora = { name: string; strength: number; enabled?: boolean };
type Style = {
  id: string; revision: string; builtin: boolean; name: string; checkpoints: string[]; linked_edit_style: string;
  loras: Lora[]; style_prompt: string; negative_prompt: string; sampler: string;
  sampler_steps: number; cfg_scale: number; live_sampler: string; live_sampler_steps: number; live_cfg_scale: number;
};
type Catalog = {styles: Style[]; samplers: string[]; models: string[]; loras: string[]; editStyles:string[]; editModels:string[]};
type Api = (path: string, method?: string, body?: string) => Promise<Response>;
type Translate = (zh: string, en: string) => string;
type StyleAction = "new" | "copy" | "save" | "delete";

export function bindStyleEditor(panel: HTMLElement, api: Api, tr: Translate,
  current: () => string, refresh: (desired?: string) => Promise<void>, showBuiltin = () => true) {
  let pending:Promise<boolean>|undefined;
  let saveDraft=()=>Promise.resolve(true);
  let data: Catalog;
  const message = document.createElement("div");
  message.setAttribute("role", "status");
  const form = document.createElement("div");
  form.className = "settingsStyleForm";
  panel.appendChild(message);
  panel.appendChild(form);
  function button(parent: HTMLElement, title: string, fn: () => void) {
    const b = createPanelButton();
    b.textContent = title;
    b.addEventListener("click", () => { if (!pending) fn(); });
    parent.appendChild(b);
    return b;
  }
  function row(parent: HTMLElement, label?: string) {
    const line = document.createElement("div");
    line.className = label ? "row settingsStyleRow" : "row";
    if (label) {
      const text = document.createElement("span");
      text.textContent = label; line.appendChild(text);
    }
    parent.appendChild(line); return line;
  }
  function menu(parent: HTMLElement, entries: [string, string][], selected: string) {
    const select = document.createElement("select");
    for (const [id, name] of entries) {
      const option = document.createElement("option");
      option.setAttribute("value", id); option.textContent = name;
      if (id === selected) option.setAttribute("selected", "selected");
      select.appendChild(option);
    }
    parent.appendChild(select);
    select.setAttribute("value", selected); return select;
  }
  const options = (names: string[]): [string, string][] => names.map(name => [name, name]);
  function field(parent: HTMLElement, type: string, value: string) {
    const input = document.createElement("input");
    input.setAttribute("type", type); input.value = value;
    parent.appendChild(input); return input;
  }
  function request(fn: () => Promise<void>) {
    if (pending) return pending;
    message.textContent = tr("正在读取／保存风格…", "Loading or saving style…");
    pending=Promise.resolve().then(fn).then(()=>{
      message.textContent = "";
      return true;
    }).catch(error=>{
      message.textContent = error instanceof Error ? error.message : String(error);
      return false;
    }).finally(()=>{pending=undefined;});
    return pending;
  }
  function draw(preset: Style) {
    form.innerHTML = "";
    const bar = document.createElement("div");
    bar.className = "settingsStyleBar";
    form.appendChild(bar);
    const tools = row(bar);
    const picker = menu(tools, data.styles.filter(s=>showBuiltin() || !s.builtin || s===preset)
      .map(s => [s.id, s.name + " (" + s.id + ")"]), preset.id);
    button(tools, tr("新建", "New"), () => void write("new"));
    button(tools, tr("另存副本", "Save Copy"), () => void write("copy"));
    button(tools, tr("刷新", "Refresh"), () => void request(() => load(preset.id)));
    if (preset.builtin) {
      const copy = row(bar);
      const label = document.createElement("span");
      label.className = "settingsStyleCopy";
      label.textContent = tr("内置样式无法修改。", "Built-in styles cannot be modified.");
      copy.appendChild(label);
      button(copy, tr("Click to edit a copy", "Click to edit a copy"), () => void write("copy"));
    }
    picker.addEventListener("change", () => {
      const next = data.styles.find(s => s.id === picker.value);
      if (next && !pending) draw(next);
    });
    const name = field(row(form, tr("名称", "Name")), "text", preset.name);
    name.style.width = "230px"; name.style.flex = "0 1 230px";
    const cp = preset.checkpoints.find(c => data.models.includes(c)) || preset.checkpoints[0] || "";
    const checkpoint = menu(row(form, tr("模型 checkpoint", "Model Checkpoint")),
      options(Array.from(new Set([...preset.checkpoints, ...data.models]))), cp);
    const candidates = [...preset.checkpoints];
    const advanced = document.createElement("div");
    advanced.style.display = "none";
    button(form,tr("checkpoint 配置（高级）","Advanced Checkpoint Configuration"),()=>{
      advanced.style.display = advanced.style.display==="none" ? "block" : "none";
    });
    form.appendChild(advanced);
    function drawCandidates() {
      advanced.innerHTML="";
      for (const [index,model] of candidates.entries()) {
        const line=row(advanced,model+(data.models.includes(model) ? "" : " · "+tr("未找到","Missing")));
        if (!preset.builtin) {
          const raise=button(line,"↑",()=>{
            [candidates[index-1],candidates[index]]=[candidates[index]!,candidates[index-1]!];
            drawCandidates();
          });
          raise.disabled=index===0;
          const remove=button(line,"×",()=>{candidates.splice(index,1);drawCandidates();});
          remove.disabled=candidates.length<2;
        }
      }
      if (!preset.builtin) {
        const available=data.models.filter(model=>!candidates.includes(model));
        if (available.length) {
          const line=row(advanced);
          const pick=menu(line,options(available),available[0]!);
          button(line,tr("添加候选模型","Add fallback checkpoint"),()=>{
            const model=pick.value || pick.getAttribute("value");
            if (model && !candidates.includes(model)) { candidates.push(model);drawCandidates(); }
          });
        }
      }
    }
    drawCandidates();
    const editRow = row(form, tr("链接的编辑样式", "Linked Edit Style"));
    const targets = data.styles.filter(s => s.id !== preset.id && (data.editStyles.includes(s.id) || s.id === preset.linked_edit_style));
    const links: [string,string][] = [[ "", tr("无","None") ], ...targets.map((s):[string,string] => [s.id,s.name])];
    if (preset.linked_edit_style && !targets.some(s => s.id === preset.linked_edit_style))
      links.push([preset.linked_edit_style, preset.linked_edit_style]);
    const editStyle = menu(editRow, links, preset.linked_edit_style);
    const showLink = () => { editRow.style.display = data.editModels.includes(checkpoint.value) ? "none" : "flex"; };
    checkpoint.addEventListener("change", () => {
      const model=checkpoint.value;
      if (model) {
        const previous=candidates.indexOf(model);
        if (previous>=0) candidates.splice(previous,1);
        candidates.unshift(model);
        drawCandidates();
      }
      showLink();
    });
    showLink();
    function prompt(label: string, description: string, value: string) {
      const line = document.createElement("div"); line.className="settingsStyleLabel"; line.textContent = label; form.appendChild(line);
      const help = document.createElement("div"); help.className="settingsStyleHelp"; help.textContent=description; form.appendChild(help);
      const area = document.createElement("textarea"); area.value = value;
      area.style.height = "30px"; area.style.minHeight = "30px";
      form.appendChild(area); return area;
    }
    const loras = preset.loras.map(lora => ({...lora}));
    const loraList = document.createElement("div");
    const loraFields = new Map<Lora,{enabled:HTMLInputElement;weight:HTMLInputElement}>();
    function readLoras() {
      for (const [lora,{enabled,weight}] of loraFields) {
        if (lora.enabled !== undefined || !enabled.checked) lora.enabled = enabled.checked;
        lora.strength = Number(weight.value);
      }
    }
    function drawLoras() {
      loraList.innerHTML = "";
      loraFields.clear();
      for (const lora of loras) {
        const line = row(loraList);
        const enabled = field(line, "checkbox", "");
        enabled.checked = lora.enabled !== false;
        enabled.setAttribute("aria-label", lora.name);
        const label = document.createElement("span"); label.textContent = lora.name;
        label.title = lora.name; line.appendChild(label);
        const weight = field(line, "number", String(lora.strength));
        weight.setAttribute("step", "0.05");
        loraFields.set(lora,{enabled,weight});
        button(line, "−", () => { readLoras(); loras.splice(loras.indexOf(lora), 1); drawLoras(); });
      }
    }
    drawLoras();
    const addLine = row(form, "LoRA");
    const filter = field(addLine,"text","");
    filter.placeholder = tr("搜索 LoRA","Search LoRA");
    const loraMenu = menu(addLine, options(data.loras), data.loras[0] || "");
    filter.addEventListener("input", () => {
      const available=data.loras.filter(name=>name.toLowerCase().includes(filter.value.trim().toLowerCase()));
      loraMenu.innerHTML="";
      for (const name of available) {
        const option=document.createElement("option");
        option.textContent=name;
        option.setAttribute("value",name);
        loraMenu.appendChild(option);
      }
      loraMenu.value=available[0] || "";
    });
    const add = button(addLine, tr("添加","Add"), () => {
      if (loraMenu.value) { readLoras(); loras.push({name: loraMenu.value, strength: 1, enabled: true}); drawLoras(); }
    });
    form.appendChild(loraList);
    const positive = prompt(tr("风格提示词", "Style Prompt"),
      tr("附加于所有提示的文本。可以使用 {prompt} 占位符来包裹提示。","Text added to every prompt. Use {prompt} as a placeholder."),preset.style_prompt);
    const negative = prompt(tr("负面提示词", "Negative Prompt"),
      tr("生成图像中需要避免事项的文本描述。","Describe what to avoid in generated images."),preset.negative_prompt);
    form.appendChild(editRow);
    const samplerLabel = document.createElement("div");
    samplerLabel.className = "settingsStyleLabel";
    samplerLabel.textContent = tr("采样器设置","Sampler Settings");
    form.appendChild(samplerLabel);
    if (preset.builtin) {
      for (const input of [name,checkpoint,editStyle,positive,negative,loraMenu,add]) input.disabled = true;
      for (const child of Array.from(loraList.querySelectorAll<HTMLInputElement>("input, .panelButton"))) child.disabled = true;
    }
    function sampling(label: string, sampler: string, steps: number, cfg: number) {
      const header = row(form);
      header.className = "row settingsStyleRow";
      const outline = button(header,"▸ "+label,()=>{
        const expanded = line.style.display === "none";
        line.style.display = expanded ? "flex" : "none";
        outline.textContent = (expanded ? "▾ " : "▸ ") + label;
        outline.setAttribute("aria-expanded",String(expanded));
      });
      outline.setAttribute("aria-expanded","false");
      const selector = menu(header, options(Array.from(new Set([sampler, ...data.samplers]))), sampler);
      const line = row(form, tr("步数 / CFG", "Steps / CFG"));
      line.style.display = "none";
      const count = field(line, "number", String(steps));
      const scale = field(line, "number", String(cfg)); scale.setAttribute("step", "0.1");
      if (preset.builtin) selector.disabled = count.disabled = scale.disabled = true;
      return () => [selector.value, Number(count.value), Number(scale.value)] as const;
    }
    const quality = sampling(tr("质量预设（生成和放大）", "Quality Preset (generate and upscale)"), preset.sampler, preset.sampler_steps, preset.cfg_scale);
    const live = sampling(tr("性能预设（实时模式）", "Performance Preset (live mode)"), preset.live_sampler, preset.live_sampler_steps, preset.live_cfg_scale);
    const actions = row(form);
    function readValues() {
      readLoras();
      const [sampler, sampler_steps, cfg_scale] = quality();
      const [live_sampler, live_sampler_steps, live_cfg_scale] = live();
      return {name: name.value, style_prompt: positive.value, negative_prompt: negative.value, loras,
        checkpoints: [...candidates], linked_edit_style:editStyle.value,
        sampler, sampler_steps, cfg_scale, live_sampler, live_sampler_steps, live_cfg_scale};
    }
    const original = JSON.stringify(readValues());
    saveDraft=()=>preset.builtin || JSON.stringify(readValues())===original ? Promise.resolve(true) : write("save");

    function write(action:StyleAction) {
      const values = readValues();
      const body = JSON.stringify({id: preset.id, revision: preset.revision, action, values:
        action === "new" ? {name: tr("新风格", "New Style"), checkpoints: [checkpoint.value]} :
        action === "delete" ? {} : {...values, name: action === "copy" ? values.name + " (Copy)" : values.name}});
      return request(async () => {
        const controls=Array.from(form.querySelectorAll<HTMLInputElement>("input, select, textarea, .panelButton"))
          .filter(control=>!control.disabled);
        controls.forEach(control=>{control.disabled=true;});
        try {
          const result:{style:Style|null}=await (await api("/styles", "POST", body)).json();
          const updated=result.style;
          if (action==="save" && updated) {
            data.styles=data.styles.map(style=>style.id===updated.id ? updated : style);
            draw(updated);
          } else await load(updated?.id);
          await refresh(updated?.id);
        } finally {
          controls.forEach(control=>{control.disabled=false;});
        }
      });
    }
    actions.className = "row settingsStyleActions";
    if (!preset.builtin) {
      button(actions, tr("保存", "Save"), () => void write("save"));
      const remove = button(actions, tr("删除", "Delete"), () => {
        remove.disabled = true;
        button(actions, tr("确认删除", "Confirm Delete"), () => void write("delete"));
        button(actions, tr("取消", "Cancel"), () => draw(preset));
      });
    }
  }
  async function load(id?: string) {
    data = await (await api("/styles")).json();
    const preset = data.styles.find(s => s.id === id) || data.styles[0];
    if (!preset) throw Error(tr("未发现风格", "No styles found"));
    draw(preset);
  }
  return {
    load:()=>{
      saveDraft=()=>Promise.resolve(true);
      return request(() => load(current()));
    },
    save:async()=>{
      if (pending && !await pending) return false;
      return saveDraft();
    },
  };
}
