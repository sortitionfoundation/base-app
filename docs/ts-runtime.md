# `@sf/base-app` — the TypeScript runtime

Everything the page needs to drive a Python engine running in a Pyodide Web
Worker. Domain-free: no group, setup or allocation anywhere in here.

```
src/rpc/      protocol types + guards, RpcError, Transport, createRpcClient, drift helper
src/worker/   manifest, bootWorker (worker side), entry.ts (the actual worker script)
src/store/    ViewStore, draft, overlay, Busy, Dialogs, PagedSource/BlockCache, status
src/files/    FileService + browser / File System Access / Electron backends, recents, unload guard
src/ui/       AppShell, Menu, Modal, Confirm/Error dialogs, BusyOverlay, Toasts, VirtualGrid, DragList
```

Import from the package root, or a sub-path (`/rpc`, `/store`, `/files`, `/ui`,
`/worker`, `/theme.css`). `svelte` is a peer dependency.

## Wiring an app

```ts
import { createRpcClient, WorkerTransport, ViewStore, Busy, Dialogs, FileService } from "@sf/base-app";

// First line of main.ts: start the worker before mounting Svelte, so the
// skeleton (driven by `client.boot`) shows while pandas loads.
// With Vite, import the worker's URL and hand it the manifest URL in the worker's name
// (groupselect-app/ts/src/main.ts does exactly this):
import engineWorkerUrl from "@sf/base-app/worker?worker&url";

const manifest = new URL("manifest.json", document.baseURI).href;
const client = createRpcClient<Api>({
  createTransport: () =>
    new WorkerTransport(
      new Worker(new URL(engineWorkerUrl, document.baseURI), { type: "module", name: `manifest:${manifest}` }),
    ),
});
const views = new ViewStore(client, { restarts: client.restarts });
```

The worker finds the manifest URL in its `name` (`new Worker(url, { name: "manifest:<url>" })`),
else a `?manifest=<url>` query, else `/manifest.json`; see `worker/manifest.ts` for the shape.
(Pass it in the `name`: a dev server may reject extra query parameters on a worker URL.)
`indexURL` and `wheelsUrl` may be **relative to the manifest** (`resolveUrl`), which makes a build
independent of where it is served; a wheel entry may carry a `path` (e.g. `<sha12>/<file>`) to
fetch from a content-hashed location while `file` stays the valid wheel filename micropip needs.
The manifest is fetched with `cache: "no-cache"`. `bootWorker` verifies each wheel's SHA-256
before installing with `micropip.install(..., deps=False)`, refuses a Pyodide
that is not the pinned version, and reports any failure as a `fatal` notice.

## Client

* Calls made before `ready`, or while restarting, **queue** and run in order.
  After a cancel, queued calls run only *after* the project has been reloaded.
* `timeoutMs` defaults to 30 s; a timeout rejects with `unavailable` and the
  late reply is ignored (it cannot interrupt blocking Python). Long runs pass
  `{ wantProgress: true, timeoutMs: Infinity }`, which also puts the client in
  `busy`.
* **Cancel** = abort the call's `signal`: the client terminates the worker,
  boots a fresh one and replays the pre-run `snapshot` event through
  `project.open { bytes, file_name, dirty: true }` (`CallOpts.rehydrateFileName`
  supplies the name). An abort that arrives *before* the snapshot waits for it
  (up to `SNAPSHOT_GRACE_MS`, 5 s): terminating earlier would lose the project. `client.restarts` ticks when that is
  done (the `ViewStore` then refetches everything); `client.rehydrateError` is
  set if the project could not be reloaded.
* Uint8Arrays inside params are found and **transferred** automatically.

## Views and mutations

`ViewStore.view(key, params)` is a readable `{status, view, stale, error}`.
Subscribing makes it *wanted*: simultaneous subscriptions share one
`views.fetch` per microtask. `store.mutate(method, params)` folds the returned
`Mutation` in (inline views replace the cached ones; `invalidated` keys are
marked stale and refetched if anything subscribes). Responses older than the
cached `rev` are dropped. A `conflict` error invalidates everything.

A restarted worker counts revisions from zero again, so a restart also resets
the store's remembered `rev`s; otherwise its first views would be dropped as
"older than what we have" and every `rev`-carrying call would conflict.

Mirroring Python's `active_views`, the store remembers the params each key was
last fetched with; Python rebuilds exactly that one inline.

`createOverlay` (optimistic transform while a call runs, rolled back on
failure) and `createDraft` (debounced slider commits that don't fight refetches)
are the only two optimism mechanisms.

## UI

Styling is **scoped CSS over `--sf-*` custom properties** (see `ui/theme.css`,
light/dark), not Tailwind classes: the primitives then need no Tailwind content
scanning of this package, and an app maps the tokens to its Tailwind theme in
one place. This is a deviation from the plan text ("Svelte + Tailwind"); the
app itself can still use Tailwind freely.

* `Menu`: submenus nest to any depth (`openPath`).
* `AppShell`: menubar, tabs, status bar, boot skeleton / fatal panel, dialog
  host, toasts, busy overlay, global shortcuts, `document.title`
  (`windowTitle()`, the Qt rules), and the `beforeunload` guard.
* Menus are data (`MenuSpec`); `whenClosed` is Qt's `show_when_closed`. Everything
  disables while a run is in flight.
* `Dialogs.confirmUnsaved()` offers **Save** / Discard / Cancel (the Qt app had
  no Save).
* `BusyOverlay`: segmented bar, current segment on asymptotic easing
  (`1 - exp(-t/τ)`, τ from the previous segment), "Round 2 of 3 — optimising…",
  elapsed timer, Cancel, and "Continue in background" after 20 s (collapses to a
  status-bar chip).
* `VirtualGrid` + `PagedSource`: 200-row blocks, ±1 prefetch, LRU 50, column
  chunks of 60 only above 60 columns, `dataToken` invalidation.
* `DragList` + `DragCoordinator`: **pointer events**, not HTML5 DnD. Lists in a
  `group` exchange items; the drop index is computed *after* removal (the Qt
  same-list bug). Keyboard: Alt+Arrow reorders within a list. Cross-list
  moves have no keyboard path inside the primitive itself; apps add a "Move to…"
  context menu that emits the same `DropMove` (groupselect-app does, for field lists
  and results groups).

## Tests

`pnpm test`: protocol examples, client, stores, files, bootstrap, UI logic and
components (jsdom), and `tests/integration/pyodide.test.ts`, which runs the **real**
`bootWorker` and RPC client against real Pyodide in a Node worker thread (it builds
`sf-base-app` with `uv`, bundles the worker with vite). `pnpm test:unit` skips it.
`pnpm typecheck` is `svelte-check` (needs TypeScript 6; svelte-check does not run on the
native TS 7 yet).

What the integration test established (these were the plan's unverified risks):

* Progress events **are delivered to the page while Python holds the worker**
  (Phase 0.1).
* `Uint8Array` → `bytes` and `Bytes` → `Uint8Array` work in both directions.
* Cancel → terminate → reboot → rehydrate works, and keeps the dirty flag.

Not covered here (the package has no pandas/numpy of its own): the *engine* under
Pyodide and load times. groupselect-app's CI covers both in real browsers and in Electron:
Pyodide 314 (Python 3.14, pandas 3.0.2) boots and runs the engine, and the Playwright
smoke tests log `boot-to-interactive` (about 7 s on a CI runner, from disk).
