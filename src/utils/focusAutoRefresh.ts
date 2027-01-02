import { ProjectFileStamp } from "../types/workspace";

export const NATIVE_DIALOG_FOCUS_COOLDOWN_MS = 300;
export const FOCUS_AUTO_REFRESH_DEBOUNCE_MS = 150;

/**
 * Tracks active native OS dialogs (e.g. Tauri folder picker) and a post-close
 * cooldown window so focus-return events triggered by closing a dialog never
 * race with the dialog result.
 */
export class NativeDialogFocusGuard {
  private activeCount = 0;
  private cooldownUntilMs = 0;
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  beginNativeDialog(): void {
    this.activeCount += 1;
  }

  endNativeDialog(cooldownMs = NATIVE_DIALOG_FOCUS_COOLDOWN_MS): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    const deadline = this.now() + Math.max(0, cooldownMs);
    if (deadline > this.cooldownUntilMs) {
      this.cooldownUntilMs = deadline;
    }
  }

  isSuppressed(nowMs: number = this.now()): boolean {
    return this.activeCount > 0 || nowMs < this.cooldownUntilMs;
  }

  reset(): void {
    this.activeCount = 0;
    this.cooldownUntilMs = 0;
  }
}

export const nativeDialogFocusGuard = new NativeDialogFocusGuard();

export interface FocusAutoRefreshGuardState {
  hasProject: boolean;
  isScanning: boolean;
  isSaving: boolean;
  dirtyRowCount: number;
  dirtyCsvCount: number;
  isTextEditing: boolean;
  hasOpenModalOrPopover: boolean;
  isNativeDialogSuppressed: boolean;
}

export function canRunFocusAutoRefresh(
  state: FocusAutoRefreshGuardState
): boolean {
  if (!state.hasProject) return false;
  if (state.isScanning || state.isSaving) return false;
  if (state.dirtyRowCount > 0 || state.dirtyCsvCount > 0) return false;
  if (state.isTextEditing) return false;
  if (state.hasOpenModalOrPopover) return false;
  if (state.isNativeDialogSuppressed) return false;
  return true;
}

export function hasBlockingDomOverlay(
  doc: Pick<Document, "querySelector"> | null | undefined =
    typeof document !== "undefined" ? document : null
): boolean {
  if (!doc) return false;
  return Boolean(
    doc.querySelector(
      '[role="dialog"], [role="alertdialog"], [data-popover-open="true"]'
    )
  );
}

/**
 * Compares two sorted `ProjectFileStamp` lists (by `resPath`).
 * Returns `false` if and only if every tracked file's `(resPath, mtimeMs, size)`
 * is identical (strict no-op when nothing changed on disk).
 */
export function hasProjectFingerprintChanged(
  prev: readonly ProjectFileStamp[] | null | undefined,
  next: readonly ProjectFileStamp[]
): boolean {
  if (!prev) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (
      a.resPath !== b.resPath ||
      a.mtimeMs !== b.mtimeMs ||
      a.size !== b.size
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the set of `resPath`s whose stamp was added, modified, or removed
 * between `prev` and `next`.
 */
export function diffProjectFingerprintChangedPaths(
  prev: readonly ProjectFileStamp[] | null | undefined,
  next: readonly ProjectFileStamp[]
): Set<string> {
  const changed = new Set<string>();
  const prevMap = new Map<string, ProjectFileStamp>();
  if (prev) {
    for (const s of prev) prevMap.set(s.resPath, s);
  }
  const seen = new Set<string>();
  for (const n of next) {
    seen.add(n.resPath);
    const p = prevMap.get(n.resPath);
    if (!p || p.mtimeMs !== n.mtimeMs || p.size !== n.size) {
      changed.add(n.resPath);
    }
  }
  if (prev) {
    for (const p of prev) {
      if (!seen.has(p.resPath)) {
        changed.add(p.resPath);
      }
    }
  }
  return changed;
}

/**
 * Merges self-written file stamps (existing modified files or newly created
 * cloned files) into the cached project fingerprint in `resPath`-sorted order
 * so TresSheet's own saves never trigger a spurious auto-refresh.
 */
export function patchProjectFingerprint(
  prev: readonly ProjectFileStamp[] | null | undefined,
  updates: readonly ProjectFileStamp[]
): ProjectFileStamp[] {
  const byPath = new Map<string, ProjectFileStamp>();
  if (prev) {
    for (const s of prev) {
      byPath.set(s.resPath, s);
    }
  }
  for (const u of updates) {
    byPath.set(u.resPath, {
      resPath: u.resPath,
      mtimeMs: u.mtimeMs,
      size: u.size,
    });
  }
  return Array.from(byPath.values()).sort((a, b) =>
    a.resPath < b.resPath ? -1 : a.resPath > b.resPath ? 1 : 0
  );
}

export function normalizeSheetDirResPrefix(dirRelPath: string): string {
  const clean = dirRelPath
    .trim()
    .replace(/^res:\/\//i, "")
    .replace(/^[/\\]+|[/\\]+$/g, "")
    .replace(/\\/g, "/");
  return clean ? `res://${clean}/` : "res://";
}

/**
 * Determines whether any transient read error reported by `scan_godot_project`
 * affects a relevant file (project.godot, `.gd`/`.uid`, loaded localization CSV,
 * a `.tres` inside a currently loaded sheet directory, or any file whose stamp
 * just changed). Unrelated untouched files will not permanently circuit-break
 * auto-refresh.
 */
export function hasRelevantTransientReadError(
  readErrors: readonly string[] | null | undefined,
  options: {
    loadedSheetDirPrefixes: readonly string[];
    loadedCsvResPaths: ReadonlySet<string>;
    changedResPaths?: ReadonlySet<string>;
  }
): boolean {
  if (!readErrors || readErrors.length === 0) return false;
  for (const resPath of readErrors) {
    if (options.changedResPaths?.has(resPath)) return true;
    if (resPath === "res://project.godot") return true;
    const lower = resPath.toLowerCase();
    if (lower.endsWith(".gd") || lower.endsWith(".uid")) return true;
    if (options.loadedCsvResPaths.has(resPath)) return true;
    if (
      lower.endsWith(".tres") &&
      options.loadedSheetDirPrefixes.some((prefix) =>
        resPath.startsWith(prefix)
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a `.tres` file's raw text begins with a valid `[gd_resource`
 * header (ignoring optional UTF-8 BOM and leading whitespace).
 */
export function hasValidGdResourceHeader(content: string): boolean {
  const trimmed = content.replace(/^\uFEFF/, "").trimStart();
  return trimmed.startsWith("[gd_resource");
}

/**
 * Decides whether a `.tres` file read during `auto_focus` staged refresh should
 * abort the refresh due to missing `[gd_resource` header (indicating Godot or
 * an external editor is mid-write/truncating the file).
 *
 * Only intercepts files that are already loaded rows or whose disk stamp just
 * changed, so a pre-existing unrelated broken `.tres` file never permanently
 * blocks auto-refresh.
 */
export function shouldInterceptInvalidTresFile(
  resPath: string,
  content: string,
  options: {
    loadedRowResPaths: ReadonlySet<string>;
    changedResPaths?: ReadonlySet<string>;
  }
): boolean {
  if (hasValidGdResourceHeader(content)) return false;
  if (options.loadedRowResPaths.has(resPath)) return true;
  if (options.changedResPaths?.has(resPath)) return true;
  return false;
}

export interface FocusRefreshScheduler {
  trigger: () => void;
  cancel: () => void;
  isInFlight: () => boolean;
}

/**
 * Debounces rapid focus events and enforces strict single-flight concurrency.
 * Any error thrown by `run` is silently swallowed so transient I/O failures
 * never surface unhandled rejections.
 */
export function createFocusRefreshScheduler(options: {
  debounceMs?: number;
  run: () => Promise<void> | void;
}): FocusRefreshScheduler {
  const debounceMs = options.debounceMs ?? FOCUS_AUTO_REFRESH_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;

  const execute = () => {
    timer = null;
    if (inFlight) return;
    inFlight = true;
    let task: Promise<void>;
    try {
      task = Promise.resolve(options.run());
    } catch {
      inFlight = false;
      return;
    }
    task
      .catch(() => {
        // Silent discard on transient errors
      })
      .finally(() => {
        inFlight = false;
      });
  };

  return {
    trigger: () => {
      if (inFlight) return;
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(execute, debounceMs);
    },
    cancel: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    isInFlight: () => inFlight,
  };
}
