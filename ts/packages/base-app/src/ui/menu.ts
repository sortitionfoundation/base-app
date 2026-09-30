/** Declarative menu spec (mirrors `_define_menu` of the Qt shell). */

export interface MenuAction {
  type: "action";
  id: string;
  /** "&New" style accelerators are not used on the web: plain label. */
  label: string;
  /** "Ctrl+N", "Ctrl+Shift+S" ("Ctrl" also matches Cmd on macOS). */
  shortcut?: string;
  description?: string;
  /** Qt's `show_when_closed`: usable with no project open. Default false. */
  whenClosed?: boolean;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
}
export interface MenuSeparator {
  type: "separator";
}
export interface MenuSubmenu {
  type: "submenu";
  id: string;
  label: string;
  whenClosed?: boolean;
  disabled?: boolean;
  items: MenuItem[];
}
export type MenuItem = MenuAction | MenuSeparator | MenuSubmenu;

export interface MenuSpec {
  id: string;
  label: string;
  items: MenuItem[];
}

export interface MenuContext {
  /** A project is open. */
  open: boolean;
  /** A long operation blocks mutating actions. */
  busy: boolean;
}

/** Whether an item can be activated (Qt: `setDisabled(not is_open ...)`). */
export function isEnabled(item: MenuAction | MenuSubmenu, ctx: MenuContext): boolean {
  if (item.disabled) return false;
  if (ctx.busy) return false;
  return ctx.open || Boolean(item.whenClosed);
}

/** A menu is disabled when none of its actions is usable. */
export function menuHasEnabled(menu: { items: MenuItem[] }, ctx: MenuContext): boolean {
  return menu.items.some(
    (i) =>
      i.type !== "separator" &&
      (i.type === "submenu" ? isEnabled(i, ctx) && menuHasEnabled(i, ctx) : isEnabled(i, ctx)),
  );
}

export interface ParsedShortcut {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

export function parseShortcut(s: string): ParsedShortcut {
  const parts = s.split("+").map((p) => p.trim());
  const key = parts.pop()!.toLowerCase();
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return { key, ctrl: mods.has("ctrl") || mods.has("cmd"), shift: mods.has("shift"), alt: mods.has("alt") };
}

export function matchShortcut(ev: KeyboardEvent, shortcut: string): boolean {
  const s = parseShortcut(shortcut);
  return (
    ev.key.toLowerCase() === s.key &&
    (ev.ctrlKey || ev.metaKey) === s.ctrl &&
    ev.shiftKey === s.shift &&
    ev.altKey === s.alt
  );
}

/** Every action in the spec, flattened (for the global shortcut handler). */
export function flattenActions(menus: MenuSpec[]): MenuAction[] {
  const out: MenuAction[] = [];
  const walk = (items: MenuItem[]): void => {
    for (const i of items) {
      if (i.type === "action") out.push(i);
      else if (i.type === "submenu") walk(i.items);
    }
  };
  for (const m of menus) walk(m.items);
  return out;
}

/** The action a key event triggers, if it is enabled. */
export function actionForKey(
  menus: MenuSpec[],
  ev: KeyboardEvent,
  ctx: MenuContext,
): MenuAction | null {
  for (const a of flattenActions(menus)) {
    if (a.shortcut && matchShortcut(ev, a.shortcut) && isEnabled(a, ctx)) return a;
  }
  return null;
}

export function displayShortcut(shortcut: string, mac: boolean): string {
  return mac ? shortcut.replace(/Ctrl\+/g, "⌘").replace(/Shift\+/g, "⇧").replace(/Alt\+/g, "⌥") : shortcut;
}
