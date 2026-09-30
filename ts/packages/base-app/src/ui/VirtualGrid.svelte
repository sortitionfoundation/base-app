<script lang="ts">
  import type { PagedSource } from "../store/paged";
  import { COLUMN_WINDOW_THRESHOLD, colWindow, columnOffsets, rowWindow } from "./virtual";

  interface Props {
    source: PagedSource;
    rowHeight?: number;
    headerHeight?: number;
    defaultColWidth?: number;
    /** Show the 1-based spreadsheet row labels in a sticky left column. */
    rowLabels?: boolean;
    rowLabelWidth?: number;
    /** Right-click on a column header (rename / disable menus live in the app). */
    oncolumncontextmenu?: (colIndex: number, ev: MouseEvent) => void;
    /** Hover text for a cell, e.g. fetched lazily by the app. */
    oncellhover?: (row: number, col: number) => void;
    label?: string;
  }
  let {
    source,
    rowHeight = 26,
    headerHeight = 30,
    defaultColWidth = 140,
    rowLabels = true,
    rowLabelWidth = 56,
    oncolumncontextmenu,
    oncellhover,
    label = "Data table",
  }: Props = $props();

  let scroller: HTMLDivElement | undefined = $state();
  let scrollTop = $state(0);
  let scrollLeft = $state(0);
  let viewportH = $state(400);
  let viewportW = $state(800);
  /** Bumped whenever a block arrives / the meta changes. */
  let tick = $state(0);

  $effect(() => source.version.subscribe((v) => (tick = v)));

  const nRows = $derived((void tick, source.nRows));
  const columns = $derived((void tick, source.columns));
  const widths = $derived(columns.map((c) => c.width ?? defaultColWidth));
  const offsets = $derived(columnOffsets(widths));
  const totalW = $derived(offsets[offsets.length - 1] ?? 0);

  const rows = $derived(rowWindow(scrollTop, Math.max(0, viewportH - headerHeight), rowHeight, nRows));
  const cols = $derived(
    columns.length > COLUMN_WINDOW_THRESHOLD
      ? colWindow(scrollLeft, Math.max(0, viewportW - rowLabelWidth), offsets)
      : { first: 0, end: columns.length },
  );

  $effect(() => {
    source.ensure(rows.first, rows.end, cols.first, cols.end);
  });

  function measure() {
    if (!scroller) return;
    viewportH = scroller.clientHeight || 400;
    viewportW = scroller.clientWidth || 800;
  }
  $effect(() => {
    measure();
    if (!scroller || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    return () => ro.disconnect();
  });

  function onscroll() {
    if (!scroller) return;
    scrollTop = scroller.scrollTop;
    scrollLeft = scroller.scrollLeft;
  }

  const rowIdx = $derived(Array.from({ length: rows.end - rows.first }, (_, i) => rows.first + i));
  const colIdx = $derived(Array.from({ length: cols.end - cols.first }, (_, i) => cols.first + i));
  const gutter = $derived(rowLabels ? rowLabelWidth : 0);
</script>

<div
  class="grid"
  role="grid"
  aria-label={label}
  aria-rowcount={nRows + 1}
  aria-colcount={columns.length}
  tabindex="0"
  bind:this={scroller}
  {onscroll}
>
  <div class="canvas" style:width="{totalW + gutter}px" style:height="{nRows * rowHeight + headerHeight}px">
    <div class="header" style:height="{headerHeight}px" style:width="{totalW + gutter}px" role="row">
      {#if rowLabels}<div class="corner" style:width="{gutter}px"></div>{/if}
      {#each colIdx as c (c)}
        <!-- svelte-ignore a11y_no_static_element_interactions, a11y_interactive_supports_focus -->
        <div
          class="hcell"
          role="columnheader"
          aria-colindex={c + 1}
          style:left="{gutter + offsets[c]!}px"
          style:width="{widths[c]}px"
          oncontextmenu={(ev) => {
            if (oncolumncontextmenu) {
              ev.preventDefault();
              oncolumncontextmenu(c, ev);
            }
          }}
          title={columns[c]?.title}
        >{columns[c]?.title}</div>
      {/each}
    </div>

    {#each rowIdx as r (r)}
      <div class="row" role="row" aria-rowindex={r + 2} style:top="{headerHeight + r * rowHeight}px" style:height="{rowHeight}px" style:width="{totalW + gutter}px">
        {#if rowLabels}
          <div class="rlabel" style:width="{gutter}px">{source.rowLabel(r) ?? ""}</div>
        {/if}
        {#each colIdx as c (c)}
          {@const v = (void tick, source.cell(r, c))}
          <!-- svelte-ignore a11y_no_static_element_interactions, a11y_interactive_supports_focus -->
          <div
            class="cell"
            class:loading={v === undefined}
            role="gridcell"
            aria-colindex={c + 1}
            style:left="{gutter + offsets[c]!}px"
            style:width="{widths[c]}px"
            onmouseenter={() => oncellhover?.(r, c)}
          >{v ?? ""}</div>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .grid {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    background: var(--sf-bg);
    color: var(--sf-fg);
    font-family: var(--sf-font);
    font-size: 0.9rem;
    border: 1px solid var(--sf-border);
    outline: none;
  }
  .grid:focus-visible {
    outline: 2px solid var(--sf-focus);
    outline-offset: -2px;
  }
  .canvas {
    position: relative;
  }
  .header {
    position: sticky;
    top: 0;
    z-index: 3;
    background: var(--sf-bg-subtle);
    border-bottom: 1px solid var(--sf-border);
    font-weight: 600;
  }
  .corner {
    position: sticky;
    left: 0;
    z-index: 4;
    height: 100%;
    background: var(--sf-bg-subtle);
    border-right: 1px solid var(--sf-border);
  }
  .hcell,
  .cell {
    position: absolute;
    top: 0;
    bottom: 0;
    padding: 0 8px;
    display: flex;
    align-items: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border-right: 1px solid var(--sf-border);
    box-sizing: border-box;
  }
  .row {
    position: absolute;
    left: 0;
    border-bottom: 1px solid var(--sf-border);
    box-sizing: border-box;
  }
  .row:hover {
    background: var(--sf-bg-hover);
  }
  .rlabel {
    position: sticky;
    left: 0;
    z-index: 2;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding-right: 8px;
    box-sizing: border-box;
    background: var(--sf-bg-subtle);
    color: var(--sf-fg-muted);
    border-right: 1px solid var(--sf-border);
    font-variant-numeric: tabular-nums;
  }
  .loading {
    background: linear-gradient(90deg, transparent, var(--sf-bg-hover), transparent);
  }
</style>
