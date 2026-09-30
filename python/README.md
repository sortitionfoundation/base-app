# sf-base-app

Generic, domain-free plumbing shared by Sortition Foundation apps that run
their Python logic client-side in Pyodide inside a Web Worker:

* `base_app.rpc` — method registry, synchronous dispatcher, marshalling,
  progress reporting, parameter coercion, the worker entry point.
* `base_app.project` — project envelope (gzip + JSON), schema migrations,
  int-key coercion, project lifecycle (`ProjectManager`).
* `base_app.views` — view-model registry, invalidation, windowing.
* `base_app.data` — DataFrame → column-major string windows.
* `base_app.testing` — drive a registry in-process under CPython.

The TypeScript counterpart is `@sf/base-app` in `../ts/packages/base-app`.
