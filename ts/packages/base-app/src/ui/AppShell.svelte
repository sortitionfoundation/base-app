<script lang="ts">
  import type { Snippet } from "svelte";
  import "./theme.css";
  import type { TabSpec } from "./types";
  import { installUnloadGuard } from "../files/unload";
  import type { BootState, ClientState } from "../rpc/client";
  import type { BootPhase } from "../rpc/protocol";
  import type { Busy } from "../store/busy";
  import type { Dialogs } from "../store/dialogs";
  import { windowTitle, type AppStatus } from "../store/status";
  import BusyOverlay from "./BusyOverlay.svelte";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import ErrorDialog from "./ErrorDialog.svelte";
  import Menu from "./Menu.svelte";
  import { actionForKey, type MenuSpec } from "./menu";
  import type { TrackerOptions } from "./progress";
  import Toasts from "./Toasts.svelte";

  interface Props {
    appName: string;
    menus: MenuSpec[];
    tabs: TabSpec[];
    activeTab: string;
    status: AppStatus | null;
    clientState: ClientState;
    boot: BootState;
    busy: Busy;
    dialogs: Dialogs;
    /** Tab content, given the active tab id. Shown when a project is open. */
    tab: Snippet<[string]>;
    /** Shown when no project is open. */
    welcome: Snippet;
    /** Extra status-bar content (right side). */
    statusbar?: Snippet;
    tracker?: TrackerOptions;
    /** Set `document.title` from the project state. Default true. */
    manageTitle?: boolean;
    mac?: boolean;
  }
  let {
    appName,
    menus,
    tabs,
    activeTab = $bindable(),
    status,
    clientState,
    boot,
    busy,
    dialogs,
    tab,
    welcome,
    statusbar,
    tracker,
    manageTitle = true,
    mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform),
  }: Props = $props();

  const BOOT_CAPTIONS: Record<BootPhase, string> = {
    runtime: "Starting Python…",
    packages: "Loading data libraries…",
    app: "Installing the app…",
    warmup: "Warming up…",
  };

  const current = $derived(busy.current);
  let busyInfo = $state.raw<import("../store/busy").BusyInfo | null>(null);
  $effect(() => current.subscribe((b) => (busyInfo = b)));
  // `.raw`: requests are matched by identity when settled, so no deep proxy.
  let dialog = $state.raw<import("../store/dialogs").DialogRequest | null>(null);
  $effect(() => dialogs.current.subscribe((d) => (dialog = d)));
  let toasts = $state.raw<import("../store/dialogs").Toast[]>([]);
  $effect(() => dialogs.toasts.subscribe((t) => (toasts = t)));

  const ready = $derived(clientState !== "booting" && clientState !== "dead");
  const isOpen = $derived(status?.status === "open");
  const menuCtx = $derived({ open: isOpen, busy: busyInfo !== null || !ready });
  let hint: string | null = $state(null);

  $effect(() => {
    if (manageTitle) document.title = windowTitle(appName, status);
  });
  $effect(() => installUnloadGuard(() => Boolean(status?.dirty)));

  function onkeydown(ev: KeyboardEvent) {
    const action = actionForKey(menus, ev, menuCtx);
    if (action) {
      ev.preventDefault();
      void action.onSelect();
    }
  }

  const bootFraction = $derived(boot.fraction ?? 0);
</script>

<svelte:window {onkeydown} />

<div class="shell">
  <Menu {menus} ctx={menuCtx} {mac} onstatus={(t) => (hint = t)} />

  <main>
    {#if clientState === "dead"}
      <section class="center fatal" role="alert">
        <h1>{appName} could not start</h1>
        <p>The calculation engine stopped unexpectedly. Reload the page to try again.</p>
      </section>
    {:else if !ready}
      <section class="center" aria-busy="true">
        <h1>{appName}</h1>
        <div class="bootbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(bootFraction * 100)}>
          <div class="bootfill" style:width="{bootFraction * 100}%"></div>
        </div>
        <p class="muted">{boot.phase ? BOOT_CAPTIONS[boot.phase] : "Loading…"}</p>
        <!-- Visible while the engine loads, so the user can read the instructions. -->
        {@render welcome()}
      </section>
    {:else if !isOpen}
      <section class="welcome">{@render welcome()}</section>
    {:else}
      <div class="tabs" role="tablist">
        {#each tabs as t (t.id)}
          <button
            role="tab"
            id="tab-{t.id}"
            aria-selected={activeTab === t.id}
            aria-controls="panel-{t.id}"
            disabled={t.disabled}
            class:active={activeTab === t.id}
            onclick={() => (activeTab = t.id)}
          >{t.label}</button>
        {/each}
      </div>
      <div class="panel" role="tabpanel" id="panel-{activeTab}" aria-labelledby="tab-{activeTab}">
        {@render tab(activeTab)}
      </div>
    {/if}
  </main>

  <footer class="statusbar">
    <span class="hint">{hint ?? ""}</span>
    {#if busyInfo?.background}
      <button class="chip" onclick={() => busy.setBackground(false)} title="Show progress">
        ⏳ {busyInfo.title}…
      </button>
    {/if}
    {#if statusbar}{@render statusbar()}{/if}
  </footer>
</div>

{#if busyInfo && !busyInfo.background}
  <BusyOverlay busy={busyInfo} {tracker} onbackground={() => busy.setBackground(true)} />
{/if}
{#if dialog?.kind === "confirm"}
  {@const req = dialog}
  <ConfirmDialog request={req} onanswer={(id) => dialogs.settle(req, id)} />
{:else if dialog?.kind === "error"}
  {@const req = dialog}
  <ErrorDialog request={req} ondismiss={() => dialogs.settle(req)} />
{/if}
<Toasts {toasts} ondismiss={(id) => dialogs.dismissToast(id)} />

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
    background: var(--sf-bg);
    color: var(--sf-fg);
    font-family: var(--sf-font);
  }
  main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .center {
    margin: auto;
    padding: 24px;
    max-width: 40rem;
    text-align: center;
  }
  .welcome {
    flex: 1;
    overflow: auto;
    padding: 24px;
  }
  .fatal h1 {
    color: var(--sf-danger);
  }
  .bootbar {
    height: 6px;
    border-radius: 3px;
    background: var(--sf-bg-hover);
    overflow: hidden;
    margin: 12px auto;
    max-width: 22rem;
  }
  .bootfill {
    height: 100%;
    background: var(--sf-accent);
    transition: width 0.3s ease;
  }
  .muted {
    color: var(--sf-fg-muted);
  }
  .tabs {
    display: flex;
    gap: 2px;
    padding: 6px 8px 0;
    border-bottom: 1px solid var(--sf-border);
    background: var(--sf-bg-subtle);
  }
  .tabs button {
    font: inherit;
    padding: 6px 16px;
    border: 1px solid transparent;
    border-bottom: 0;
    border-radius: var(--sf-radius) var(--sf-radius) 0 0;
    background: none;
    color: var(--sf-fg-muted);
    cursor: pointer;
  }
  .tabs button.active {
    background: var(--sf-bg);
    border-color: var(--sf-border);
    color: var(--sf-fg);
    margin-bottom: -1px;
  }
  .tabs button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .panel {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
  }
  .statusbar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 3px 10px;
    border-top: 1px solid var(--sf-border);
    background: var(--sf-bg-subtle);
    font-size: 0.85rem;
    color: var(--sf-fg-muted);
  }
  .hint {
    flex: 1;
  }
  .chip {
    font: inherit;
    border: 1px solid var(--sf-border);
    background: var(--sf-bg);
    color: var(--sf-fg);
    border-radius: 999px;
    padding: 1px 10px;
    cursor: pointer;
  }
  @media (max-width: 600px) {
    .tabs button {
      padding: 6px 10px;
    }
  }
</style>
