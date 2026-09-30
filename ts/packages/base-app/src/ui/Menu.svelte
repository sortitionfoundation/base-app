<script lang="ts">
  import { displayShortcut, isEnabled, menuHasEnabled, type MenuAction, type MenuContext, type MenuItem, type MenuSpec, type MenuSubmenu } from "./menu";

  interface Props {
    menus: MenuSpec[];
    ctx: MenuContext;
    mac?: boolean;
    onstatus?: (text: string | null) => void;
  }
  let { menus, ctx, mac = false, onstatus }: Props = $props();

  let openId: string | null = $state(null);
  /** Ids of the open submenus, outermost first (submenus can nest). */
  let openPath: string[] = $state([]);
  let bar: HTMLElement | undefined = $state();

  function toggle(id: string) {
    openId = openId === id ? null : id;
    openPath = [];
  }

  function activate(item: MenuAction) {
    if (!isEnabled(item, ctx)) return;
    openId = null;
    openPath = [];
    onstatus?.(null);
    void item.onSelect();
  }

  function onwindowpointerdown(ev: PointerEvent) {
    if (openId && bar && !bar.contains(ev.target as Node)) openId = null;
  }

  function onbarkeydown(ev: KeyboardEvent) {
    const idx = menus.findIndex((m) => m.id === openId);
    if (ev.key === "Escape") {
      openId = null;
      openPath = [];
    } else if (ev.key === "ArrowRight" && idx >= 0 && openPath.length === 0) {
      openId = menus[(idx + 1) % menus.length]!.id;
    } else if (ev.key === "ArrowLeft" && idx >= 0) {
      if (openPath.length > 0) openPath = openPath.slice(0, -1);
      else openId = menus[(idx - 1 + menus.length) % menus.length]!.id;
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      const container = (ev.target as HTMLElement).closest<HTMLElement>("[role=menu]");
      if (!container) return;
      ev.preventDefault();
      const items = [...container.querySelectorAll<HTMLElement>(":scope > li > [role=menuitem]:not([disabled])")];
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = ev.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
      items[next]?.focus();
    }
  }
</script>

<svelte:window onpointerdown={onwindowpointerdown} />

{#snippet entries(items: MenuItem[], depth: number)}
  {#each items as item, i (item.type === "separator" ? `sep${i}` : item.id)}
    {#if item.type === "separator"}
      <li role="separator" class="sep"></li>
    {:else if item.type === "submenu"}
      {@render submenu(item, depth)}
    {:else}
      <li>
        <button
          role="menuitem"
          class="item"
          disabled={!isEnabled(item, ctx)}
          onclick={() => activate(item)}
          onmouseenter={() => onstatus?.(item.description ?? null)}
          onmouseleave={() => onstatus?.(null)}
        >
          <span>{item.label}</span>
          {#if item.shortcut}<span class="kbd">{displayShortcut(item.shortcut, mac)}</span>{/if}
        </button>
      </li>
    {/if}
  {/each}
{/snippet}

{#snippet submenu(item: MenuSubmenu, depth: number)}
  <li class="subwrap">
    <button
      role="menuitem"
      class="item"
      aria-haspopup="menu"
      aria-expanded={openPath[depth] === item.id}
      disabled={!isEnabled(item, ctx)}
      onclick={() =>
        (openPath = openPath[depth] === item.id ? openPath.slice(0, depth) : [...openPath.slice(0, depth), item.id])}
    >
      <span>{item.label}</span><span class="kbd">▸</span>
    </button>
    {#if openPath[depth] === item.id}
      <ul role="menu" class="dropdown sub">{@render entries(item.items, depth + 1)}</ul>
    {/if}
  </li>
{/snippet}

<div class="bar" role="menubar" tabindex="-1" bind:this={bar} onkeydown={onbarkeydown}>
  {#each menus as menu (menu.id)}
    <div class="top">
      <button
        role="menuitem"
        class="title"
        aria-haspopup="menu"
        aria-expanded={openId === menu.id}
        disabled={!menuHasEnabled(menu, ctx)}
        onclick={() => toggle(menu.id)}
        onmouseenter={() => openId && openId !== menu.id && menuHasEnabled(menu, ctx) && (openId = menu.id)}
      >{menu.label}</button>
      {#if openId === menu.id}
        <ul role="menu" class="dropdown">{@render entries(menu.items, 0)}</ul>
      {/if}
    </div>
  {/each}
</div>

<style>
  .bar {
    display: flex;
    gap: 2px;
    padding: 2px 6px;
    background: var(--sf-bg-subtle);
    border-bottom: 1px solid var(--sf-border);
    font-family: var(--sf-font);
  }
  .top {
    position: relative;
  }
  .title,
  .item {
    font: inherit;
    color: var(--sf-fg);
    background: none;
    border: 0;
    cursor: pointer;
    text-align: left;
  }
  .title {
    padding: 4px 10px;
    border-radius: var(--sf-radius);
  }
  .title:hover:not(:disabled),
  .title[aria-expanded="true"] {
    background: var(--sf-bg-hover);
  }
  .dropdown {
    position: absolute;
    z-index: 900;
    top: 100%;
    left: 0;
    min-width: 14rem;
    margin: 0;
    padding: 4px;
    list-style: none;
    background: var(--sf-bg);
    border: 1px solid var(--sf-border);
    border-radius: var(--sf-radius);
    box-shadow: var(--sf-shadow);
  }
  .sub {
    top: 0;
    left: 100%;
  }
  .subwrap {
    position: relative;
  }
  .item {
    display: flex;
    justify-content: space-between;
    gap: 2rem;
    width: 100%;
    padding: 5px 10px;
    border-radius: 4px;
  }
  .item:hover:not(:disabled),
  .item:focus-visible {
    background: var(--sf-accent);
    color: var(--sf-accent-fg);
    outline: none;
  }
  .item:disabled,
  .title:disabled {
    color: var(--sf-fg-muted);
    opacity: 0.55;
    cursor: default;
  }
  .kbd {
    color: inherit;
    opacity: 0.7;
    font-size: 0.85em;
  }
  .sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--sf-border);
  }
</style>
