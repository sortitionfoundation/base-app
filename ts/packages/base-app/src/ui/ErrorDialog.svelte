<script lang="ts">
  import type { ErrorRequest } from "../store/dialogs";
  import Button from "./Button.svelte";
  import Modal from "./Modal.svelte";

  interface Props {
    request: ErrorRequest;
    ondismiss: () => void;
  }
  let { request, ondismiss }: Props = $props();

  const err = $derived(request.error);
  const details = $derived(
    [err.pytype && `${err.pytype}`, err.detail, err.traceback].filter(Boolean).join("\n\n"),
  );
  let copied = $state(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(`${err.message}\n\n${details}`);
      copied = true;
    } catch {
      /* clipboard unavailable: the text is selectable below */
    }
  }
</script>

<Modal title={request.title} onclose={ondismiss} width="38rem">
  <p class="msg">{err.message}</p>
  {#if err.fieldErrors.length > 0}
    <ul class="fields">
      {#each err.fieldErrors as f (f.field + f.message)}
        <li><code>{f.field}</code>: {f.message}</li>
      {/each}
    </ul>
  {/if}
  {#if err.hasDetails}
    <details>
      <summary>Details</summary>
      <pre>{details}</pre>
    </details>
  {/if}
  {#snippet footer()}
    {#if err.hasDetails}
      <Button onclick={copy}>{copied ? "Copied" : "Copy details"}</Button>
    {/if}
    <Button variant="primary" onclick={ondismiss} autofocus>OK</Button>
  {/snippet}
</Modal>

<style>
  .msg {
    margin: 0 0 8px;
    white-space: pre-wrap;
  }
  .fields {
    margin: 0 0 8px;
    padding-left: 1.2rem;
  }
  code {
    font-family: var(--sf-font-mono);
  }
  details {
    margin-top: 8px;
  }
  summary {
    cursor: pointer;
    color: var(--sf-fg-muted);
  }
  pre {
    max-height: 16rem;
    overflow: auto;
    background: var(--sf-bg-subtle);
    border: 1px solid var(--sf-border);
    border-radius: var(--sf-radius);
    padding: 8px;
    font-family: var(--sf-font-mono);
    font-size: 0.8rem;
    white-space: pre-wrap;
    user-select: text;
  }
</style>
