/**
 * Closing the tab or window must not silently discard work (the Qt app only
 * checked on File -> Quit). Returns a disposer.
 */
export function installUnloadGuard(isDirty: () => boolean, target: Window = window): () => void {
  const handler = (ev: BeforeUnloadEvent): string | undefined => {
    if (!isDirty()) return undefined;
    ev.preventDefault();
    try {
      ev.returnValue = ""; // required by some browsers
    } catch {
      /* read-only on synthetic events */
    }
    return "";
  };
  target.addEventListener("beforeunload", handler);
  return () => target.removeEventListener("beforeunload", handler);
}
