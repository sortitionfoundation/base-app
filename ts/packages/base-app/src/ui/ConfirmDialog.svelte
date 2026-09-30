<script lang="ts">
  import type { ConfirmRequest } from "../store/dialogs";
  import Button from "./Button.svelte";
  import Modal from "./Modal.svelte";

  interface Props {
    request: ConfirmRequest;
    onanswer: (id: string) => void;
  }
  let { request, onanswer }: Props = $props();
</script>

<Modal title={request.title} onclose={() => onanswer(request.cancelId)}>
  <p class="msg">{request.message}</p>
  {#snippet footer()}
    {#each request.buttons as b (b.id)}
      <Button variant={b.variant ?? "default"} onclick={() => onanswer(b.id)} autofocus={b.variant === "primary"}>{b.label}</Button>
    {/each}
  {/snippet}
</Modal>

<style>
  .msg {
    margin: 0;
    white-space: pre-wrap;
  }
</style>
