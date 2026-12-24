// 通用右键菜单
import { formatShortcut } from "../shortcuts";

export interface CtxItem {
  label: string;
  shortcut?: string;
  run: () => void | Promise<void>;
  disabled?: boolean | (() => boolean);
  checked?: boolean | (() => boolean);
}

export type CtxEntry = CtxItem | "sep";

let activeMenu: HTMLElement | null = null;
let cleanup: (() => void) | null = null;

export function closeContextMenu(): void {
  if (activeMenu) activeMenu.remove();
  activeMenu = null;
  cleanup?.();
  cleanup = null;
}

export function showContextMenu(x: number, y: number, entries: CtxEntry[]): void {
  closeContextMenu();

  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  menu.setAttribute("role", "menu");

  for (const entry of entries) {
    if (entry === "sep") {
      const sep = document.createElement("div");
      sep.className = "ctx-sep";
      menu.appendChild(sep);
      continue;
    }
    const item = document.createElement("button");
    item.type = "button";
    item.className = "ctx-item";
    item.setAttribute("role", "menuitem");
    // 不抢焦点：右键菜单操作（复制/剪切/表格编辑）要作用于原焦点元素
    item.addEventListener("mousedown", (e) => e.preventDefault());
    const disabled = typeof entry.disabled === "function" ? entry.disabled() : entry.disabled === true;
    const checked = typeof entry.checked === "function" ? entry.checked() : entry.checked === true;
    item.disabled = disabled;
    const label = document.createElement("span");
    label.textContent = (checked ? "✓ " : "") + entry.label;
    item.title = entry.label;
    item.appendChild(label);
    if (entry.shortcut) {
      const sc = document.createElement("span");
      sc.className = "menu-shortcut";
      sc.textContent = formatShortcut(entry.shortcut);
      item.appendChild(sc);
    }
    item.addEventListener("click", () => {
      closeContextMenu();
      void entry.run();
    });
    menu.appendChild(item);
  }

  document.body.appendChild(menu);

  // 先布局再量尺寸，贴边时向内收
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const onDown = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) closeContextMenu();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeContextMenu();
    }
  };
  const onScroll = () => closeContextMenu();
  const onBlur = () => closeContextMenu();

  window.addEventListener("mousedown", onDown, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("blur", onBlur);
  cleanup = () => {
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("blur", onBlur);
  };
  activeMenu = menu;
}
