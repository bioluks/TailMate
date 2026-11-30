type Child = Node | string | null | undefined | false;
type Props = Record<string, string | number | boolean | null | undefined>;

/** Creates an element; attribute values are set as text, never parsed as markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "class") element.className = String(value);
      else element.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) element.append(child);
  }
  return element;
}

const SVG = "http://www.w3.org/2000/svg";

/** The companion's module glyph (android/res/drawable/ic_module.xml). */
export const MODULE_PATH = "M3,3h6v6H3zM15,3h6v6h-6zM3,15h6v6H3zM15,15h6v6h-6zM9,5h6v2H9zM5,9h2v6H5zM17,9h2v6h-2zM9,17h6v2H9z";
/** The companion's back arrow (Ui.backBar). */
export const BACK_PATH = "M20 12H4M11 5l-7 7 7 7";

export function icon(path: string, stroke: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const shape = document.createElementNS(SVG, "path");
  shape.setAttribute("d", path);
  if (stroke) {
    shape.setAttribute("fill", "none");
    shape.setAttribute("stroke", "currentColor");
    shape.setAttribute("stroke-width", "2");
    shape.setAttribute("stroke-linecap", "round");
    shape.setAttribute("stroke-linejoin", "round");
  } else {
    shape.setAttribute("fill", "currentColor");
  }
  svg.append(shape);
  return svg;
}

export function show(element: HTMLElement, visible: boolean): void {
  if (element.hidden === visible) element.hidden = !visible;
}

export function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

export type Control = HTMLButtonElement | HTMLInputElement | HTMLSelectElement;

/** Records whether status permits the control; a control that is mid-operation stays disabled until it finishes. */
export function allow(control: Control, permitted: boolean): void {
  control.dataset.blocked = String(!permitted);
  const disabled = !permitted || control.getAttribute("aria-busy") === "true";
  if (control.disabled !== disabled) control.disabled = disabled;
}

export function markBusy(control: Control, busy: boolean): void {
  if (busy) {
    control.setAttribute("aria-busy", "true");
    control.disabled = true;
  } else {
    control.removeAttribute("aria-busy");
    control.disabled = control.dataset.blocked === "true";
  }
}

/** Status-driven checked state; a switch the user just flipped keeps its optimistic state until its command ends. */
export function setChecked(input: HTMLInputElement, checked: boolean): void {
  if (input.getAttribute("aria-busy") !== "true" && input.checked !== checked) input.checked = checked;
}
