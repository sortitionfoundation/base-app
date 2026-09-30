import type { Transport } from "../src/rpc/transport";
import type { BootInfo } from "../src/rpc/protocol";

export const BOOT_INFO: BootInfo = {
  appVersion: "1.0.0",
  pyodideVersion: "0.0.0",
  packages: {},
  capabilities: { sharedArrayBuffer: false, fileSystemAccess: false },
};

/** A scriptable stand-in for the worker. */
export class FakeTransport implements Transport {
  sent: Array<{ message: any; transfer: Transferable[] }> = [];
  terminated = false;
  private handler: (m: unknown) => void = () => {};
  private errHandler: (m: string) => void = () => {};
  /** Called for every request; reply via `reply`/`emit`. */
  onRequest: (req: any, t: FakeTransport) => void = () => {};

  post(message: unknown, transfer: Transferable[] = []): void {
    if (this.terminated) throw new Error("posted to a terminated worker");
    this.sent.push({ message, transfer });
    queueMicrotask(() => this.onRequest(message, this));
  }
  onMessage(h: (m: unknown) => void): void {
    this.handler = h;
  }
  onError(h: (m: string) => void): void {
    this.errHandler = h;
  }
  terminate(): void {
    this.terminated = true;
  }

  // -- worker side ------------------------------------------------------
  fromWorker(m: unknown): void {
    if (!this.terminated) this.handler(m);
  }
  boot(phase: "runtime" | "packages" | "app" | "warmup", fraction: number | null = null): void {
    this.fromWorker({ v: 1, t: "note", kind: "boot", data: { phase, fraction } });
  }
  ready(): void {
    this.fromWorker({ v: 1, t: "note", kind: "ready", data: BOOT_INFO });
  }
  reply(id: string, result: unknown): void {
    this.fromWorker({ v: 1, t: "res", id, ok: true, result, ms: 1 });
  }
  fail(id: string, kind: string, message: string): void {
    this.fromWorker({ v: 1, t: "res", id, ok: false, error: { kind, message } });
  }
  event(id: string, kind: "progress" | "snapshot" | "log", data: unknown): void {
    this.fromWorker({ v: 1, t: "evt", id, kind, data });
  }
  crash(message: string): void {
    this.errHandler(message);
  }
}

/** A factory remembering every transport it created. */
export function fakeFactory(autoReady = true, autoRestart = false) {
  const made: FakeTransport[] = [];
  const create = (): Transport => {
    const t = new FakeTransport();
    made.push(t);
    if (autoReady && (made.length === 1 || autoRestart)) queueMicrotask(() => t.ready());
    return t;
  };
  return { made, create, last: () => made[made.length - 1]! };
}

export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
