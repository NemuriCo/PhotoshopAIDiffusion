type Lora = { name: string; strength: number; enabled?: boolean };
type Style = {
  id: string; revision: string; builtin: boolean; name: string; checkpoints: string[]; linked_edit_style: string;
  loras: Lora[]; style_prompt: string; negative_prompt: string; sampler: string;
  sampler_steps: number; cfg_scale: number; live_sampler: string; live_sampler_steps: number; live_cfg_scale: number;
};
type Catalog = {styles: Style[]; samplers: string[]; models: string[]; loras: string[]; editStyles:string[]; editModels:string[]};
type Api = (path: string, method?: string, body?: string) => Promise<Response>;
type Translate = (zh: string, en: string) => string;

export function bindStyleEditor(open: HTMLElement, panel: HTMLElement, api: Api, tr: Translate,
  current: () => string, refresh: (desired?: string) => Promise<void>) {
  let busy = false;
  let visible = false;
  let data: Catalog;
  const message = document.createElement("div");
  const form = document.createElement("div");
  panel.appendChild(message);
  panel.appendChild(form);
  function button(parent: HTMLElement, title: string, fn: () => void) {
    const b = document.createElement("button");
    b.textContent = title;
    b.addEventListener("click", () => { if (!busy) fn(); });
    parent.appendChild(b);
    return b;
  }
  function row(parent: HTMLElement, label?: string) {
    const line = document.createElement("div");
    line.className = "row";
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
      select.appendChild(option);
    }
    select.setAttribute("value", selected);
    parent.appendChild(select); return select;
  }
  const options = (names: string[]): [string, string][] => names.map(name => [name, name]);
  function field(parent: HTMLElement, type: string, value: string) {
    const input = document.createElement("input");
    input.setAttribute("type", type); input.value = value;
    parent.appendChild(input); return input;
  }
  async function request(fn: () => Promise<void>) {
    if (busy) return;
    busy = true; message.textContent = tr("正在读取／保存风格…", "Loading or saving style…");
    try { await fn(); message.textContent = ""; }
    catch (e) { message.textContent = String(e); }
    finally { busy = false; }
  }
  function draw(preset: Style) {
    form.innerHTML = "";
    const picker = menu(row(form), data.styles.map(s => [s.id, s.name]), preset.id);
    picker.addEventListener("change", () => {
      const next = data.styles.find(s => s.id === picker.value);
      if (next && !busy) draw(next);
    });
    const name = field(row(form, tr("名称", "Name")), "text", preset.name);
    const cp = preset.checkpoints.find(c => data.models.includes(c)) || preset.checkpoints[0] || "";
    const checkpoint = menu(row(form, tr("模型", "Checkpoint")),
      options(Array.from(new Set([...preset.checkpoints, ...data.models]))), cp);
    const editRow = row(form, tr("关联编辑风格", "Linked Edit Style"));
    const targets = data.styles.filter(s => s.id !== preset.id && (data.editStyles.includes(s.id) || s.id === preset.linked_edit_style));
    const links: [string,string][] = [[ "", tr("无","None") ], ...targets.map((s):[string,string] => [s.id,s.name])];
    if (preset.linked_edit_style && !targets.some(s => s.id === preset.linked_edit_style))
      links.push([preset.linked_edit_style, preset.linked_edit_style]);
    const editStyle = menu(editRow, links, preset.linked_edit_style);
    const showLink = () => { editRow.style.display = data.editModels.includes(checkpoint.value) ? "none" : "flex"; };
    checkpoint.addEventListener("change", showLink);
    showLink();
    function prompt(label: string, value: string) {
      const line = document.createElement("div"); line.textContent = label; form.appendChild(line);
      const area = document.createElement("textarea"); area.value = value; form.appendChild(area); return area;
    }
    const positive = prompt(tr("风格提示词", "Style Prompt"), preset.style_prompt);
    const negative = prompt(tr("负面提示词", "Negative Prompt"), preset.negative_prompt);
    const loras = preset.loras.map(lora => ({...lora}));
    const loraList = document.createElement("div"); form.appendChild(loraList);
    function drawLoras() {
      loraList.innerHTML = "";
      for (const lora of loras) {
        const line = row(loraList);
        const enabled = field(line, "checkbox", "");
        enabled.checked = lora.enabled !== false;
        enabled.addEventListener("change", () => { lora.enabled = enabled.checked; });
        const label = document.createElement("span"); label.textContent = lora.name;
        label.title = lora.name; line.appendChild(label);
        const weight = field(line, "number", String(lora.strength));
        weight.setAttribute("step", "0.05");
        weight.addEventListener("input", () => { lora.strength = Number(weight.value); });
        button(line, "−", () => { loras.splice(loras.indexOf(lora), 1); drawLoras(); });
      }
    }
    drawLoras();
    const addLine = row(form, "LoRA");
    const loraMenu = menu(addLine, options(data.loras), data.loras[0] || "");
    button(addLine, "+", () => {
      if (loraMenu.value) { loras.push({name: loraMenu.value, strength: 1, enabled: true}); drawLoras(); }
    });
    function sampling(label: string, sampler: string, steps: number, cfg: number) {
      const selector = menu(row(form, label), options(Array.from(new Set([sampler, ...data.samplers]))), sampler);
      const line = row(form, tr("步数 / CFG", "Steps / CFG"));
      const count = field(line, "number", String(steps));
      const scale = field(line, "number", String(cfg)); scale.setAttribute("step", "0.1");
      return () => [selector.value, Number(count.value), Number(scale.value)] as const;
    }
    const quality = sampling(tr("质量", "Quality"), preset.sampler, preset.sampler_steps, preset.cfg_scale);
    const live = sampling(tr("实时", "Live"), preset.live_sampler, preset.live_sampler_steps, preset.live_cfg_scale);
    const actions = row(form);
    async function write(action: "new" | "copy" | "save" | "delete") {
      await request(async () => {
        const [sampler, sampler_steps, cfg_scale] = quality();
        const [live_sampler, live_sampler_steps, live_cfg_scale] = live();
        const values = {name: name.value, style_prompt: positive.value, negative_prompt: negative.value, loras,
          checkpoints: checkpoint.value === cp ? preset.checkpoints : [checkpoint.value], linked_edit_style:editStyle.value,
          sampler, sampler_steps, cfg_scale, live_sampler, live_sampler_steps, live_cfg_scale};
        const body = {id: preset.id, revision: preset.revision, action, values:
          action === "new" ? {name: tr("新风格", "New Style"), checkpoints: [checkpoint.value]} :
          action === "delete" ? {} : {...values, name: action === "copy" ? values.name + " (Copy)" : values.name}};
        const result = await (await api("/styles", "POST", JSON.stringify(body))).json();
        const next = result.style?.id;
        await refresh(next); await load(next);
      });
    }
    button(actions, tr("新建", "New"), () => void write("new"));
    button(actions, tr("另存副本", "Save Copy"), () => void write("copy"));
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
  open.addEventListener("click", () => {
    visible = !visible; panel.style.display = visible ? "block" : "none";
    if (visible) void request(() => load(current()));
  });
}
