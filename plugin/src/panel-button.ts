type PanelButton = HTMLElement & {disabled: boolean; value: string};

function buttonAt(target: EventTarget | null): PanelButton | undefined {
  for (let element = target as HTMLElement | null; element; element = element.parentElement) {
    if (element.classList?.contains("panelButton")) return element as PanelButton;
  }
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
  function clearPress() {
    pressed?.removeAttribute("data-pressed");
    pressed = undefined;
  }
  document.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    clearPress();
    const button = buttonAt(event.target);
    if (!button || button.disabled) return;
    pressed = button;
    button.setAttribute("data-pressed", "");
  }, true);
  document.addEventListener("pointerout", event => {
    if (pressed && buttonAt(event.target) === pressed && buttonAt(event.relatedTarget) !== pressed) clearPress();
  }, true);
  document.addEventListener("pointerup", clearPress, true);
  document.addEventListener("pointercancel", clearPress, true);
  document.addEventListener("blur", event => {
    if (event.target === pressed) clearPress();
  }, true);
  document.addEventListener("click", event => {
    if (buttonAt(event.target)?.disabled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  return clearPress;
}
