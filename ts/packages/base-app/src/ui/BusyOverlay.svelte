<script lang="ts">
  import type { BusyInfo } from "../store/busy";
  import { ProgressTracker, formatElapsed, type ProgressView, type TrackerOptions } from "./progress";
  import Button from "./Button.svelte";
  import Modal from "./Modal.svelte";

  interface Props {
    busy: BusyInfo;
    tracker?: TrackerOptions;
    /** Offer "continue in background" after this long (0 disables). */
    backgroundAfterMs?: number;
    onbackground?: () => void;
  }
  let { busy, tracker: trackerOptions = {}, backgroundAfterMs = 20_000, onbackground }: Props = $props();

  // One tracker per operation.
  const tracker = $derived.by(() => {
    void busy.id;
    return new ProgressTracker({ ...trackerOptions, now: Date.now });
  });
  let view: ProgressView = $state({ segments: null, completed: 0, fill: null, caption: "Starting…", elapsedMs: 0 });

  $effect(() => {
    if (busy.progress) tracker.update(busy.progress);
  });
  $effect(() => {
    const t = tracker;
    view = t.view();
    const timer = setInterval(() => (view = t.view()), 100);
    return () => clearInterval(timer);
  });

  const segments = $derived(view.segments ? Array.from({ length: view.segments }, (_, i) => i) : null);
  const canBackground = $derived(Boolean(onbackground) && backgroundAfterMs > 0 && view.elapsedMs >= backgroundAfterMs);
</script>

<Modal title={busy.title} width="26rem">
  <div class="wrap" role="progressbar" aria-label={busy.title} aria-valuemin="0" aria-valuemax="100"
       aria-valuenow={view.segments ? Math.round(((view.completed + (view.fill ?? 0)) / view.segments) * 100) : view.fill !== null ? Math.round(view.fill * 100) : undefined}>
    {#if segments}
      <div class="segments">
        {#each segments as i (i)}
          <div class="seg" class:done={i < view.completed}>
            {#if i === view.completed}
              <div class="fill shimmer" style:width="{(view.fill ?? 0) * 100}%"></div>
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      <div class="seg single">
        {#if view.fill === null}
          <div class="fill indeterminate"></div>
        {:else}
          <div class="fill shimmer" style:width="{view.fill * 100}%"></div>
        {/if}
      </div>
    {/if}
  </div>
  <div class="caption" aria-live="polite">
    <span>{view.caption}</span>
    <span class="elapsed">{formatElapsed(view.elapsedMs)}</span>
  </div>
  {#snippet footer()}
    {#if canBackground}<Button onclick={() => onbackground?.()}>Continue in background</Button>{/if}
    {#if busy.cancel}<Button onclick={() => busy.cancel?.()}>Cancel</Button>{/if}
  {/snippet}
</Modal>

<style>
  .segments {
    display: flex;
    gap: 4px;
  }
  .seg {
    position: relative;
    flex: 1;
    height: 10px;
    border-radius: 5px;
    background: var(--sf-bg-hover);
    overflow: hidden;
  }
  .seg.done {
    background: var(--sf-accent);
  }
  .fill {
    height: 100%;
    background: var(--sf-accent);
    border-radius: 5px;
    transition: width 0.12s linear;
  }
  .shimmer {
    background-image: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.45), transparent);
    background-size: 200% 100%;
    background-color: var(--sf-accent);
    animation: shimmer 1.2s linear infinite;
  }
  .indeterminate {
    width: 35%;
    animation: slide 1.1s ease-in-out infinite alternate;
  }
  .caption {
    margin-top: 10px;
    display: flex;
    justify-content: space-between;
    color: var(--sf-fg-muted);
    font-size: 0.9rem;
  }
  .elapsed {
    font-variant-numeric: tabular-nums;
  }
  @keyframes shimmer {
    from { background-position: 200% 0; }
    to { background-position: -200% 0; }
  }
  @keyframes slide {
    from { margin-left: 0; }
    to { margin-left: 65%; }
  }
  @media (prefers-reduced-motion: reduce) {
    .shimmer, .indeterminate { animation: none; }
  }
</style>
