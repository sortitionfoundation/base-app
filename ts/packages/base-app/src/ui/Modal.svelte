<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    title: string;
    /** Called on Escape / backdrop click. Omit to make the modal sticky. */
    onclose?: () => void;
    children: Snippet;
    footer?: Snippet;
    width?: string;
    labelledby?: string;
  }
  let { title, onclose, children, footer, width = "32rem" }: Props = $props();

  let panel: HTMLDivElement | undefined = $state();
  let previouslyFocused: Element | null = null;

  $effect(() => {
    previouslyFocused = document.activeElement;
    const first = panel?.querySelector<HTMLElement>(
      "[data-autofocus], button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
    );
    (first ?? panel)?.focus();
    return () => {
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
    };
  });

  function onkeydown(ev: KeyboardEvent) {
    if (ev.key === "Escape" && onclose) {
      ev.stopPropagation();
      onclose();
    } else if (ev.key === "Tab" && panel) {
      // Keep focus inside the dialog.
      const f = [...panel.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
        (e) => !e.hasAttribute("disabled"),
      );
      if (f.length === 0) return;
      const first = f[0]!;
      const last = f[f.length - 1]!;
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="backdrop" onkeydown={onkeydown} onpointerdown={(e) => e.target === e.currentTarget && onclose?.()}>
  <div class="panel" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" style:width bind:this={panel}>
    <h2>{title}</h2>
    <div class="body">{@render children()}</div>
    {#if footer}<div class="footer">{@render footer()}</div>{/if}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .panel {
    max-width: 100%;
    max-height: 100%;
    overflow: auto;
    background: var(--sf-bg);
    color: var(--sf-fg);
    border: 1px solid var(--sf-border);
    border-radius: var(--sf-radius);
    box-shadow: var(--sf-shadow);
    padding: 20px;
    font-family: var(--sf-font);
    outline: none;
  }
  h2 {
    margin: 0 0 12px;
    font-size: 1.1rem;
  }
  .body {
    line-height: 1.45;
  }
  .footer {
    margin-top: 18px;
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
  }
</style>
