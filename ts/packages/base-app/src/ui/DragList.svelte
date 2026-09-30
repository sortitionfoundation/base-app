<script lang="ts">
  import type { Snippet } from "svelte";
  import { DRAG_THRESHOLD, type DragCoordinator, type DragItem, type DragState, type DropMove } from "./dnd";

  interface Props {
    id: string;
    /** Lists exchange items only within a group. */
    group: string;
    items: DragItem[];
    coordinator: DragCoordinator;
    title?: string;
    orientation?: "vertical" | "horizontal";
    emptyText?: string;
    disabled?: boolean;
    accepts?: (item: DragItem, fromList: string) => boolean;
    onmove: (move: DropMove) => void;
    item?: Snippet<[DragItem]>;
  }
  let {
    id,
    group,
    items,
    coordinator,
    title,
    orientation = "vertical",
    emptyText = "Drop here",
    disabled = false,
    accepts,
    onmove,
    item: itemSnippet,
  }: Props = $props();

  let listEl: HTMLUListElement | undefined = $state();
  const itemEls: Record<string, HTMLElement | undefined> = $state({});
  let drag = $state<DragState | null>(null);
  let pending: { itemId: string; x: number; y: number; pointerId: number } | null = null;

  $effect(() => {
    const unregister = coordinator.register({
      id,
      group,
      orientation,
      containerRect: () => listEl?.getBoundingClientRect() ?? null,
      itemRects: () => items.map((i) => itemEls[i.id]?.getBoundingClientRect() ?? { left: 0, top: 0, right: 0, bottom: 0 }),
      items: () => items,
      accepts: disabled ? () => false : accepts,
    });
    const unsubscribe = coordinator.subscribe((s) => (drag = s));
    return () => {
      unsubscribe();
      unregister();
    };
  });

  function onpointerdown(ev: PointerEvent, it: DragItem) {
    if (disabled || ev.button !== 0) return;
    pending = { itemId: it.id, x: ev.clientX, y: ev.clientY, pointerId: ev.pointerId };
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
  }

  function onpointermove(ev: PointerEvent) {
    if (pending && !coordinator.dragging) {
      if (Math.hypot(ev.clientX - pending.x, ev.clientY - pending.y) < DRAG_THRESHOLD) return;
      coordinator.start(id, pending.itemId, ev.clientX, ev.clientY);
    } else if (coordinator.dragging && coordinator.dragging.fromList === id) {
      coordinator.move(ev.clientX, ev.clientY);
    }
  }

  function finish(ev: PointerEvent, cancelled: boolean) {
    const had = pending;
    pending = null;
    (ev.currentTarget as HTMLElement).releasePointerCapture?.(ev.pointerId);
    if (!had || coordinator.dragging?.fromList !== id) return;
    if (cancelled) coordinator.cancel();
    else {
      const move = coordinator.end();
      if (move) onmove(move);
    }
  }

  /** Keyboard alternative: Alt+Arrow reorders within the list. */
  function onkeydown(ev: KeyboardEvent, it: DragItem, index: number) {
    if (disabled) return;
    if (ev.key === "Escape" && coordinator.dragging) {
      coordinator.cancel();
      return;
    }
    if (!ev.altKey) return;
    const back = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
    const fwd = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
    const to = ev.key === back ? index - 1 : ev.key === fwd ? index + 1 : null;
    if (to === null || to < 0 || to >= items.length) return;
    ev.preventDefault();
    onmove({ itemId: it.id, fromList: id, toList: id, toIndex: to });
    queueMicrotask(() => itemEls[it.id]?.focus());
  }

  const over = $derived(drag?.overList === id ? drag : null);
  /** Where the insertion line shows, in terms of the original item order. */
  const slot = $derived(over?.slot ?? null);
  const dragged = $derived(drag?.fromList === id ? drag.itemId : null);
  const ghostLabel = $derived(drag ? items.find((i) => i.id === drag!.itemId)?.label : null);
</script>

<div class="wrap" class:horizontal={orientation === "horizontal"}>
  {#if title}<h3 class="title">{title}</h3>{/if}
  <ul class="list" class:over={over !== null} class:disabled aria-label={title ?? id} data-draglist={id} bind:this={listEl}>
    {#each items as it, i (it.id)}
      {#if slot === i}<li class="line" aria-hidden="true"></li>{/if}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <li
        class="item"
        class:dragged={dragged === it.id}
        tabindex={disabled ? -1 : 0}
        aria-roledescription="draggable item"
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        bind:this={itemEls[it.id]}
        onpointerdown={(ev) => onpointerdown(ev, it)}
        {onpointermove}
        onpointerup={(ev) => finish(ev, false)}
        onpointercancel={(ev) => finish(ev, true)}
        onkeydown={(ev) => onkeydown(ev, it, i)}
      >
        {#if itemSnippet}{@render itemSnippet(it)}{:else}{it.label}{/if}
      </li>
    {/each}
    {#if slot !== null && slot >= items.length}<li class="line" aria-hidden="true"></li>{/if}
    {#if items.length === 0 && slot === null}<li class="empty">{emptyText}</li>{/if}
  </ul>
</div>

{#if drag && drag.fromList === id}
  <div class="ghost" style:left="{drag.x + 10}px" style:top="{drag.y + 10}px" aria-hidden="true">{ghostLabel}</div>
{/if}

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    min-width: 0;
    font-family: var(--sf-font);
  }
  .title {
    margin: 0 0 4px;
    font-size: 0.9rem;
    font-weight: 600;
  }
  .list {
    flex: 1;
    min-height: 3rem;
    margin: 0;
    padding: 4px;
    list-style: none;
    border: 1px solid var(--sf-border);
    border-radius: var(--sf-radius);
    background: var(--sf-bg);
    overflow: auto;
    touch-action: none;
  }
  .horizontal .list {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .list.over {
    border-color: var(--sf-accent);
    box-shadow: 0 0 0 1px var(--sf-accent);
  }
  .item {
    padding: 4px 8px;
    margin: 2px 0;
    border-radius: 4px;
    background: var(--sf-bg-subtle);
    border: 1px solid var(--sf-border);
    cursor: grab;
    user-select: none;
    touch-action: none;
  }
  .horizontal .item {
    margin: 0;
  }
  .item:focus-visible {
    outline: 2px solid var(--sf-focus);
  }
  .item.dragged {
    opacity: 0.4;
  }
  .disabled .item {
    cursor: default;
    opacity: 0.7;
  }
  .line {
    height: 2px;
    margin: 1px 0;
    background: var(--sf-accent);
    border-radius: 1px;
    list-style: none;
  }
  .horizontal .line {
    width: 2px;
    height: auto;
    align-self: stretch;
  }
  .empty {
    color: var(--sf-fg-muted);
    font-style: italic;
    padding: 4px 8px;
  }
  .ghost {
    position: fixed;
    z-index: 2000;
    pointer-events: none;
    padding: 4px 10px;
    border-radius: 4px;
    background: var(--sf-accent);
    color: var(--sf-accent-fg);
    box-shadow: var(--sf-shadow);
    font-family: var(--sf-font);
    font-size: 0.9rem;
  }
</style>
