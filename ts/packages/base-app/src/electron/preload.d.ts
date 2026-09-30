import type { SfElectronApi } from "../files/backends";

/** What `preload.ts` in the Electron wrapper exposes on `window`. */
declare global {
  interface Window {
    sfElectron?: SfElectronApi;
  }
}
export {};
