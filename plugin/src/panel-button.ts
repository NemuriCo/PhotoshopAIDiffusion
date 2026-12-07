type PanelButton = HTMLElement & {disabled: boolean; value: string};

function buttonAt(target: EventTarget | null): PanelButton | undefined {
  for (let element = target as HTMLElement | null; element; element = element.parentElement) {
    if (element.classList?.contains("panelButton")) return element as PanelButton;
  }
}

function tooltipText(button: PanelButton) {
  if (button.classList.contains("historyHit")) return "";
  return button.getAttribute("data-tooltip") || button.title ||
    (button.classList.contains("commandHit") || (button.textContent || "").trim().length <= 1
      ? button.getAttribute("aria-label") || "" : "");
}

function showTooltip(button: PanelButton, text: string) {
  let root: HTMLElement | null = button;
  while (root && root !== document.body && root.tagName !== "DIALOG") root = root.parentElement;
  if (!root) return;

  const bounds = root.getBoundingClientRect(), anchor = button.getBoundingClientRect();
  const inset = 6;
  if (bounds.width <= inset * 2 || bounds.height <= inset * 2 || !anchor.width || !anchor.height ||
      anchor.bottom <= bounds.top || anchor.top >= bounds.bottom) return;
  const tip = document.createElement("div");
  tip.className = "panelTooltip";
  tip.setAttribute("aria-hidden", "true");
  tip.textContent = text;
  const left = Math.max(bounds.left + inset, anchor.left);
  const right = Math.min(bounds.right - inset, anchor.right);
  const roomRight = bounds.right - inset - left;
  const roomLeft = right - bounds.left - inset;
  const alignRight = roomLeft > roomRight;
  const width = Math.min(248, alignRight ? roomLeft : roomRight);
  if (alignRight) tip.style.right = Math.round(bounds.right - right) + "px";
  else tip.style.left = Math.round(left) + "px";
  tip.style.maxWidth = Math.floor(width) + "px";
  const below = anchor.bottom + inset;
  const roomBelow = bounds.bottom - inset - below;
  const roomAbove = anchor.top - bounds.top - inset * 2;
  const placeBelow = roomBelow >= 72 || roomBelow >= roomAbove;
  const height = placeBelow ? roomBelow : roomAbove;
  if (width < 40 || height < 31) return;
  if (placeBelow) tip.style.top = Math.round(below) + "px";
  else tip.style.bottom = Math.round(bounds.bottom - anchor.top + inset) + "px";
  tip.style.maxHeight = Math.floor(height) + "px";
  root.appendChild(tip);
  return tip;
}

function prepareButton(element: HTMLElement) {
  const button = element as PanelButton;
  Object.defineProperty(button, "disabled", {
    get: () => button.getAttribute("aria-disabled") === "true",
    set(disabled: boolean) {
      const value = String(!!disabled);
      if (button.getAttribute("aria-disabled") === value) return;
      button.setAttribute("aria-disabled", value);
      button.setAttribute("tabindex", disabled ? "-1" : "0");
      if (disabled) button.removeAttribute("data-pressed");
    }
  });
  button.value = button.getAttribute("value") ?? "";
  button.addEventListener("keydown", event => {
    if (button.disabled || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const click = new Event("click", {bubbles: true, cancelable: true});
    Object.assign(click, {ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey});
    button.dispatchEvent(click);
  });
  return button;
}

export function createPanelButton(className = "textButton") {
  const button = document.createElement("div");
  button.className = "panelButton " + className;
  button.setAttribute("role", "button");
  button.setAttribute("tabindex", "0");
  return prepareButton(button);
}

export function installPanelButtons() {
  for (const button of Array.from(document.querySelectorAll<HTMLElement>(".panelButton"))) prepareButton(button);

  let pressed: PanelButton | undefined;
  let hovered: PanelButton | undefined;
  let tooltip: HTMLElement | undefined;
  let tipTimer: ReturnType<typeof setTimeout> | undefined;
  function clearPress() {
    pressed?.removeAttribute("data-pressed");
    pressed = undefined;
  }
  function hideTooltip() {
    if (tipTimer !== undefined) clearTimeout(tipTimer);
    tipTimer = undefined;
    hovered = undefined;
    tooltip?.remove();
    tooltip = undefined;
  }
  document.addEventListener("pointerover", event => {
    const button = buttonAt(event.target);
    if (button === hovered) return;
    hideTooltip();
    if (!button || event.buttons || event.pointerType === "touch" || !tooltipText(button)) return;
    hovered = button;
    tipTimer = setTimeout(() => {
      tipTimer = undefined;
      const text = tooltipText(button);
      if (text) tooltip = showTooltip(button, text);
    }, 550);
  }, true);
  document.addEventListener("pointerdown", event => {
    hideTooltip();
    if (event.button !== 0) return;
    clearPress();
    const button = buttonAt(event.target);
    if (!button || button.disabled) return;
    pressed = button;
    button.setAttribute("data-pressed", "");
  }, true);
  document.addEventListener("pointerout", event => {
    if (pressed && buttonAt(event.target) === pressed && buttonAt(event.relatedTarget) !== pressed) clearPress();
    if (hovered && buttonAt(event.target) === hovered && buttonAt(event.relatedTarget) !== hovered) hideTooltip();
  }, true);
  document.addEventListener("pointerup", clearPress, true);
  const reset = () => { clearPress(); hideTooltip(); };
  document.addEventListener("pointercancel", reset, true);
  document.addEventListener("scroll", hideTooltip, true);
  document.addEventListener("blur", event => {
    if (event.target === pressed) clearPress();
    if (event.target === hovered || event.target === document) hideTooltip();
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") hideTooltip();
  }, true);
  document.addEventListener("click", event => {
    hideTooltip();
    if (buttonAt(event.target)?.disabled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  return reset;
}
