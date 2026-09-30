<script lang="ts">
  import type { Toast } from "../store/dialogs";
  interface Props {
    toasts: Toast[];
    ondismiss: (id: number) => void;
  }
  let { toasts, ondismiss }: Props = $props();
</script>

<div class="stack" aria-live="polite">
  {#each toasts as t (t.id)}
    <div class="toast" class:error={t.kind === "error"} role={t.kind === "error" ? "alert" : "status"}>
      <span>{t.message}</span>
      <button aria-label="Dismiss" onclick={() => ondismiss(t.id)}>×</button>
    </div>
  {/each}
</div>

<style>
  .stack {
    position: fixed;
    right: 16px;
    bottom: 40px;
    z-index: 1100;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: min(28rem, calc(100vw - 32px));
  }
  .toast {
    display: flex;
    gap: 12px;
    align-items: start;
    padding: 10px 14px;
    background: var(--sf-fg);
    color: var(--sf-bg);
    border-radius: var(--sf-radius);
    box-shadow: var(--sf-shadow);
    font-family: var(--sf-font);
  }
  .toast.error {
    background: var(--sf-danger);
    color: #fff;
  }
  button {
    margin-left: auto;
    background: none;
    border: 0;
    color: inherit;
    font-size: 1.2rem;
    line-height: 1;
    cursor: pointer;
  }
</style>
