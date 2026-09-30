<script lang="ts">
  import AppShell from "../src/ui/AppShell.svelte";
  let { activeTab: initial, ...rest }: Record<string, any> = $props();
  // svelte-ignore state_referenced_locally
  let activeTab = $state(initial);
</script>

{#snippet tab(id: string)}<p>content:{id}</p>{/snippet}
{#snippet welcome()}<p>welcome-text</p>{/snippet}

<AppShell {...rest as any} {tab} {welcome} bind:activeTab />
