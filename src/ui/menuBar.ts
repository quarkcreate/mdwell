// 顶部菜单栏（Typora 式下拉菜单）
import { formatShortcut } from "../shortcuts";

export interface MenuAction {
  label: string;
  shortcut?: string;
  run: (anchor?: HTMLElement, rect?: DOMRect) => void | Promise<void>;
  checked?: () => boolean;
  disabled?: () => boolean;
}

export type MenuEntry = MenuAction | "sep";

export interface MenuDef {
  label: string;
  items: MenuEntry[];
}

/** 同一 host 重新构建菜单时先清理旧监听，避免语言切换反复重建导致监听堆积。 */
const barCleanups = new WeakMap<HTMLElement, () => void>();

export function createMenuBar(host: HTMLElement, menus: MenuDef[]): void {
  barCleanups.get(host)?.();
  barCleanups.delete(host);
  host.classList.add("menubar");
  host.innerHTML = "";

  const panel = document.createElement("div");
  panel.className = "menu-panel";
  panel.hidden = true;

  const tabs: HTMLButtonElement[] = [];
  let openIndex = -1;
  // 鼠标移出菜单栏/下拉区域后延迟收起，避免移动到下拉框缝隙时误关
  let closeTimer: number | undefined;
  const cancelCloseTimer = () => {
    if (closeTimer !== undefined) {
      window.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };
  const close = () => {
    cancelCloseTimer();
    openIndex = -1;
    panel.hidden = true;
    for (const t of tabs) t.classList.remove("menu-open");
  };
  const scheduleClose = () => {
    cancelCloseTimer();
    closeTimer = window.setTimeout(() => {
      closeTimer = undefined;
      close();
    }, 200);
  };

  const fill = (menu: MenuDef) => {
    panel.innerHTML = "";
    for (const entry of menu.items) {
      if (entry === "sep") {
        const sep = document.createElement("div");
        sep.className = "menu-sep";
        panel.appendChild(sep);
        continue;
      }
      const item = document.createElement("button");
      item.type = "button";
      item.className = "menu-item";
      // 不抢焦点：点菜单后编辑器的焦点/选区要保持，复制/剪切才能对原选区生效
      item.addEventListener("mousedown", (e) => e.preventDefault());
      item.disabled = entry.disabled?.() === true;
      const label = document.createElement("span");
      const checked = entry.checked?.() === true;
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
        // 关闭面板后再取 rect 会变成 0，所以先量好位置再关
        const rect = item.getBoundingClientRect();
        close();
        void entry.run(item, rect);
      });
      panel.appendChild(item);
    }
  };

  const open = (index: number) => {
    const menu = menus[index];
    if (!menu) return;
    openIndex = index;
    fill(menu);
    panel.hidden = false;
    // 900px 最小窗口下靠右菜单不能超出视口：先量宽度再向内夹紧
    const hostRect = host.getBoundingClientRect();
    const desiredLeft = Math.min(
      hostRect.left + tabs[index].offsetLeft,
      window.innerWidth - panel.getBoundingClientRect().width - 8,
    );
    panel.style.left = `${Math.max(8, desiredLeft) - hostRect.left}px`;
    for (let i = 0; i < tabs.length; i++) tabs[i].classList.toggle("menu-open", i === index);
  };

  menus.forEach((menu, index) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "menu-tab";
    tab.addEventListener("mousedown", (e) => e.preventDefault());
    tab.textContent = menu.label;
    tab.addEventListener("click", (e) => {
      e.stopPropagation();
      if (openIndex === index) close();
      else open(index);
    });
    tab.addEventListener("mouseenter", () => {
      if (openIndex >= 0 && openIndex !== index) open(index);
    });
    tabs.push(tab);
    host.appendChild(tab);
  });
  host.appendChild(panel);

  // 面板是 host 的子节点：鼠标离开菜单栏+下拉区域（含间隙）时延迟收起
  const onLeave = () => {
    if (openIndex >= 0) scheduleClose();
  };
  host.addEventListener("mouseleave", onLeave);
  host.addEventListener("mouseenter", cancelCloseTimer);

  const onDown = (e: MouseEvent) => {
    if (!host.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  window.addEventListener("mousedown", onDown, true);
  window.addEventListener("keydown", onKey);
  window.addEventListener("blur", close);

  barCleanups.set(host, () => {
    cancelCloseTimer();
    host.removeEventListener("mouseleave", onLeave);
    host.removeEventListener("mouseenter", cancelCloseTimer);
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("blur", close);
  });
}
