export function bindPrompt(activate:()=>void, cleared?:()=>void) {
  const field = (id:string) => document.getElementById(id) as HTMLTextAreaElement;
  const positive = field("positive"), regional = field("regionalPositive"), negative = field("negative");
  const grip = field("promptGrip"), showNegative = document.getElementById("showNegative") as HTMLInputElement;
  const lineHeight = 17, maxLines = 40;
  let lines = 2;
  let customLines = false;
  let drag: {id:number; y:number; lines:number} | undefined;
  try {
    const saved = typeof localStorage === "undefined" ? null : localStorage.getItem("krita.promptLineCount");
    if (saved && Number.isInteger(Number(saved)) && Number(saved) >= 1 && Number(saved) <= maxLines) {
      lines = Number(saved); customLines = true;
    }
  } catch (error) { console.warn("Prompt Line Count",error); }
  function resize(count:number) {
    lines = Math.max(1,Math.min(maxLines,count));
    positive.style.height = (lines * lineHeight + 10) + "px";
    if(regional)regional.style.height=positive.style.height;
    grip.setAttribute("aria-valuenow",String(lines));
  }
  function save() {
    customLines = true;
    try { if (typeof localStorage !== "undefined") localStorage.setItem("krita.promptLineCount",String(lines)); }
    catch (error) { console.warn("Prompt Line Count",error); }
  }
  function placeGrip() {
    field("positiveField").style.marginBottom = showNegative.checked ? "0px" : "4px";
    field("negativeField").style.display = showNegative.checked ? "block" : "none";
    const regionActive=field("prompts")?.getAttribute("data-region-active")==="true";
    field(showNegative.checked && !regionActive ? "negativeField" : "positiveField").appendChild(grip);
  }
  showNegative.addEventListener("change",() => { negative.value = ""; cleared?.(); placeGrip(); });
  grip.addEventListener("pointerdown",event => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = {id:event.pointerId,y:event.clientY,lines};
    grip.setPointerCapture?.(event.pointerId);
  });
  document.addEventListener("pointermove",event => {
    if (drag && event.pointerId === drag.id) resize(drag.lines + Math.round((event.clientY-drag.y)/lineHeight));
  });
  const finish = (event:PointerEvent) => {
    if (drag && drag.id === event.pointerId) { drag = undefined; save(); }
  };
  document.addEventListener("pointerup",finish);
  document.addEventListener("pointercancel",finish);
  grip.addEventListener("keydown",event => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault(); resize(lines+(event.key === "ArrowUp" ? -1 : 1)); save();
    }
  });
  for (const input of [positive,negative,regional]) {
    if(!input)continue;
    input.addEventListener("keydown",event => {
      if (event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing) {
        event.preventDefault(); activate();
      }
    });
    input.addEventListener("blur",() => { input.scrollTop = 0; });
  }
  resize(lines); placeGrip();
  return (preferred?:number, replaceLocal = false) => {
    if (replaceLocal) {
      customLines = false;
      try { localStorage.removeItem("krita.promptLineCount"); }
      catch (error) { console.warn("Prompt Line Count",error); }
    }
    placeGrip();
    if (!customLines && preferred !== undefined && Number.isInteger(preferred) && preferred >= 1 && preferred <= maxLines && preferred !== lines)
      resize(preferred);
  };
}
