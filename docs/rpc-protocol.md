# RPC protocol (internal)

Envelopes are plain objects over structured clone; see
`ts/packages/base-app/src/rpc/protocol.ts` for the types and
`protocol/examples.json` for a scripted session. This protocol is **internal**
and free to change; OpenDLP is to get the separate, intent-level `sf.embed/1`
contract (designed, **not implemented yet**: see groupselect-app `docs/opendlp.md`).

## Calls

`req {v, t, id, method, params, wantProgress?}` -> 0..n `evt` -> one `res`.
`dispatch()` is synchronous and never throws: failures are `res` with
`ok: false` and an `error {kind, message, pytype?, detail?, traceback?, data?}`.

| kind | raised by | UI |
|---|---|---|
| `user` | `UserError` | message verbatim |
| `validation` | bad params / envelope (`data.errors: {field, message}[]`) | message + fields |
| `not_found` | unknown method/view, `NotFoundError` | message verbatim |
| `conflict` | stale `rev` (`data: {expected_rev, current_rev}`) | refetch + retry |
| `cancelled` | `CancelledError` | - |
| `internal` | any other exception | generic text + traceback under "Details" |
| `unavailable` | client side (worker dead / booting) | - |

## State model

* Python owns all state. A **view** is a pure, fully formatted snapshot
  `(ctx, params) -> dict`, stamped with `key` and `rev`.
* **Mutating** methods bump `rev`, set `dirty` (unless `dirties=False`) and
  return a `Mutation {rev, dirty, result, views, invalidated}`:
  declared `invalidates` views are rebuilt *inline* (parameterised views with
  the params they were last fetched with); windows / never-fetched / no-longer
  resolving views are listed in `invalidated` for the client to refetch. One
  round trip per interaction. `"*"` invalidates everything (open/new/close);
  `app.status` is always included.
* A mutating method whose params have a `rev` field is **checked**: a
  mismatch raises `conflict` before the handler runs.
* `rev` is monotonic for the life of the worker; it is never reset by
  open/close, so a stale overlay can never match by coincidence.

## Differences from the original plan text

* `Mutation` gained `result` (the handler's own return value) and
  `invalidated`; the plan's `{rev, dirty, views}` had nowhere to put either.
* `RpcEvent.kind` gained `"snapshot"` (the pre-run project bytes used to
  rehydrate after cancel-by-terminate) alongside `progress` and `log`.
* `@registry.method(..., dirties=False)` for mutating calls that must not mark
  the project dirty (open / new / close / save).
* Extra modules: `base_app.context` (`BaseContext`), `base_app.rpc.builtin`
  (`views.fetch`, `project.*`, `app.status`, `app.ping`) and
  `base_app.rpc.schema` (registry -> plain data for the drift check).
* Marshalling never creates PyProxies and rejects non-string dict keys
  instead of converting them (the int-key trap again).
* Project files: gzip with `mtime=0` (byte-deterministic), a decompression
  size cap, and no reader for the old jsonpickle format.
* `project.open` takes an optional `dirty` flag (default false). The client
  uses it to rehydrate after a cancel without losing the "unsaved changes"
  state. The Pyodide worker also maps JS `null` to `None` (`denull`): Pyodide's
  `to_py` otherwise turns `null` into the `jsnull` sentinel, which no params
  rule accepts.
* Client, worker bootstrap, stores, shell, window-title rules, recent files,
  last directory, the `beforeunload` guard, `VirtualGrid` and `DragList`
  landed in Phase 5: see `ts-runtime.md`. The host bridge (`sf.embed/1`) is not implemented yet.
