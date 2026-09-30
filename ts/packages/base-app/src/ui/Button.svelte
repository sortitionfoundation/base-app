<script lang="ts">
  import type { Snippet } from "svelte";
  interface Props {
    variant?: "primary" | "danger" | "default";
    disabled?: boolean;
    type?: "button" | "submit";
    onclick?: (ev: MouseEvent) => void;
    children: Snippet;
    autofocus?: boolean;
  }
  let { variant = "default", disabled = false, type = "button", onclick, children, autofocus = false }: Props = $props();
</script>

<button class={variant} {type} {disabled} {onclick} data-autofocus={autofocus ? "" : undefined}>{@render children()}</button>

<style>
  button {
    font: inherit;
    padding: 6px 14px;
    border-radius: var(--sf-radius);
    border: 1px solid var(--sf-border);
    background: var(--sf-bg-subtle);
    color: var(--sf-fg);
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    background: var(--sf-bg-hover);
  }
  button:focus-visible {
    outline: 2px solid var(--sf-focus);
    outline-offset: 1px;
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .primary {
    background: var(--sf-accent);
    border-color: var(--sf-accent);
    color: var(--sf-accent-fg);
  }
  .primary:hover:not(:disabled) {
    filter: brightness(1.08);
    background: var(--sf-accent);
  }
  .danger {
    color: var(--sf-danger);
    border-color: var(--sf-danger);
  }
</style>
