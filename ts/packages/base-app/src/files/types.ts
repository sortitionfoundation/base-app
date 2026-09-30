/** What the app asks the file layer for, and what it gets back. */

export interface FileFilter {
  /** Shown to the user: "GroupSelect project". */
  description: string;
  /** Lower-case extensions with the dot: [".gspr"]. */
  extensions: string[];
  mime?: string;
}

export interface OpenRequest {
  filters: FileFilter[];
  /** Directory memory key: pickers reopen where this kind of file was last used. */
  id?: string;
}

export interface OpenedFile {
  name: string;
  bytes: Uint8Array;
  /** Re-openable reference (Electron path); absent in the browser. */
  ref?: string;
}

export interface SaveRequest {
  name: string;
  bytes: Uint8Array;
  mime: string;
  filters?: FileFilter[];
  id?: string;
  /** Ask where to save even if this document has a known destination. */
  saveAs?: boolean;
  /** Destination from an earlier save of the same document. */
  target?: SaveTarget | null;
}

/** An opaque handle to where a document was last written. */
export type SaveTarget =
  | { kind: "fsa"; handle: FileSystemFileHandle }
  | { kind: "path"; path: string };

export interface SavedFile {
  name: string;
  target: SaveTarget | null;
}

/** One way of getting bytes in and out. The app never knows which. */
export interface FileBackend {
  readonly kind: "browser" | "fsa" | "electron" | "host";
  /** `null` = the user cancelled. */
  open(req: OpenRequest): Promise<OpenedFile | null>;
  save(req: SaveRequest): Promise<SavedFile | null>;
  /** Re-open by `OpenedFile.ref` (recent files), if supported. */
  openRef?(ref: string): Promise<OpenedFile | null>;
}
