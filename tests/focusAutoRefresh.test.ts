import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isActiveElementTextEditing } from "../src/utils/editableTarget";
import {
  canRunFocusAutoRefresh,
  createFocusRefreshScheduler,
  diffProjectFingerprintChangedPaths,
  hasProjectFingerprintChanged,
  hasRelevantTransientReadError,
  hasValidGdResourceHeader,
  NativeDialogFocusGuard,
  normalizeSheetDirResPrefix,
  patchProjectFingerprint,
  shouldInterceptInvalidTresFile,
} from "../src/utils/focusAutoRefresh";
import { ProjectFileStamp } from "../src/types/workspace";

function mockElement(props: {
  tagName: string;
  type?: string;
  value?: string;
  imeProxy?: string;
  isContentEditable?: boolean;
}): Element {
  return {
    tagName: props.tagName.toUpperCase(),
    type: props.type,
    value: props.value,
    dataset: props.imeProxy !== undefined ? { imeProxy: props.imeProxy } : {},
    isContentEditable: Boolean(props.isContentEditable),
  } as unknown as Element;
}

describe("isActiveElementTextEditing", () => {
  it("returns false for non-text elements and idle IME proxy", () => {
    expect(isActiveElementTextEditing(null)).toBe(false);
    expect(isActiveElementTextEditing(mockElement({ tagName: "body" }))).toBe(false);
    expect(isActiveElementTextEditing(mockElement({ tagName: "button" }))).toBe(false);
    expect(
      isActiveElementTextEditing(
        mockElement({ tagName: "input", type: "checkbox" })
      )
    ).toBe(false);
    expect(
      isActiveElementTextEditing(
        mockElement({ tagName: "input", type: "text", imeProxy: "true", value: "" })
      )
    ).toBe(false);
  });

  it("returns true for text inputs, textareas, contentEditable, and non-empty IME proxy", () => {
    expect(
      isActiveElementTextEditing(mockElement({ tagName: "input", type: "text" }))
    ).toBe(true);
    expect(
      isActiveElementTextEditing(mockElement({ tagName: "input", type: "number" }))
    ).toBe(true);
    expect(isActiveElementTextEditing(mockElement({ tagName: "textarea" }))).toBe(
      true
    );
    expect(
      isActiveElementTextEditing(
        mockElement({ tagName: "div", isContentEditable: true })
      )
    ).toBe(true);
    expect(
      isActiveElementTextEditing(
        mockElement({
          tagName: "input",
          type: "text",
          imeProxy: "true",
          value: "zhong",
        })
      )
    ).toBe(true);
  });
});

describe("NativeDialogFocusGuard", () => {
  it("suppresses while active, during <300ms cooldown, and handles nested calls", () => {
    let now = 1000;
    const guard = new NativeDialogFocusGuard(() => now);

    expect(guard.isSuppressed()).toBe(false);

    guard.beginNativeDialog();
    expect(guard.isSuppressed()).toBe(true);

    // Nested dialog
    guard.beginNativeDialog();
    guard.endNativeDialog(300);
    // Outer dialog still active
    now = 2000;
    expect(guard.isSuppressed()).toBe(true);

    // Close outer dialog at t=2000 -> cooldown until t=2300
    guard.endNativeDialog(300);
    expect(guard.isSuppressed()).toBe(true);

    now = 2299;
    expect(guard.isSuppressed()).toBe(true);

    now = 2300;
    expect(guard.isSuppressed()).toBe(false);
  });
});

describe("canRunFocusAutoRefresh", () => {
  const baseSafe = {
    hasProject: true,
    isScanning: false,
    isSaving: false,
    dirtyRowCount: 0,
    dirtyCsvCount: 0,
    isTextEditing: false,
    hasOpenModalOrPopover: false,
    isNativeDialogSuppressed: false,
  };

  it("allows refresh only when every precondition is satisfied", () => {
    expect(canRunFocusAutoRefresh(baseSafe)).toBe(true);
    expect(canRunFocusAutoRefresh({ ...baseSafe, hasProject: false })).toBe(false);
    expect(canRunFocusAutoRefresh({ ...baseSafe, isScanning: true })).toBe(false);
    expect(canRunFocusAutoRefresh({ ...baseSafe, isSaving: true })).toBe(false);
    expect(canRunFocusAutoRefresh({ ...baseSafe, dirtyRowCount: 1 })).toBe(false);
    expect(canRunFocusAutoRefresh({ ...baseSafe, dirtyCsvCount: 1 })).toBe(false);
    expect(canRunFocusAutoRefresh({ ...baseSafe, isTextEditing: true })).toBe(false);
    expect(
      canRunFocusAutoRefresh({ ...baseSafe, hasOpenModalOrPopover: true })
    ).toBe(false);
    expect(
      canRunFocusAutoRefresh({ ...baseSafe, isNativeDialogSuppressed: true })
    ).toBe(false);
  });
});

describe("Project fingerprint diffing and self-save patching", () => {
  const baseStamps: ProjectFileStamp[] = [
    { resPath: "res://data/items/sword.tres", mtimeMs: 1000, size: 120 },
    { resPath: "res://project.godot", mtimeMs: 900, size: 400 },
    { resPath: "res://scripts/item.gd", mtimeMs: 950, size: 220 },
  ];

  it("returns false for identical stamps and true on mtime, size, add, or delete", () => {
    const clone = baseStamps.map((s) => ({ ...s }));
    expect(hasProjectFingerprintChanged(baseStamps, clone)).toBe(false);
    expect(hasProjectFingerprintChanged(null, baseStamps)).toBe(true);

    // mtime changed
    const mtimeChanged = clone.map((s) =>
      s.resPath.endsWith("sword.tres") ? { ...s, mtimeMs: 1001 } : s
    );
    expect(hasProjectFingerprintChanged(baseStamps, mtimeChanged)).toBe(true);
    expect(
      Array.from(diffProjectFingerprintChangedPaths(baseStamps, mtimeChanged))
    ).toEqual(["res://data/items/sword.tres"]);

    // size changed
    const sizeChanged = clone.map((s) =>
      s.resPath.endsWith("item.gd") ? { ...s, size: 221 } : s
    );
    expect(hasProjectFingerprintChanged(baseStamps, sizeChanged)).toBe(true);

    // file added
    const added = [
      { resPath: "res://data/items/axe.tres", mtimeMs: 1200, size: 90 },
      ...clone,
    ];
    expect(hasProjectFingerprintChanged(baseStamps, added)).toBe(true);
    expect(diffProjectFingerprintChangedPaths(baseStamps, added).has("res://data/items/axe.tres")).toBe(true);

    // file deleted
    const deleted = clone.slice(1);
    expect(hasProjectFingerprintChanged(baseStamps, deleted)).toBe(true);
    expect(diffProjectFingerprintChangedPaths(baseStamps, deleted).has("res://data/items/sword.tres")).toBe(true);
  });

  it("patches self-saved modified and newly cloned files without spurious refresh", () => {
    const patched = patchProjectFingerprint(baseStamps, [
      { resPath: "res://data/items/sword.tres", mtimeMs: 2000, size: 155 },
      { resPath: "res://data/items/axe.tres", mtimeMs: 2001, size: 140 },
    ]);

    const expectedFromDisk: ProjectFileStamp[] = [
      { resPath: "res://data/items/axe.tres", mtimeMs: 2001, size: 140 },
      { resPath: "res://data/items/sword.tres", mtimeMs: 2000, size: 155 },
      { resPath: "res://project.godot", mtimeMs: 900, size: 400 },
      { resPath: "res://scripts/item.gd", mtimeMs: 950, size: 220 },
    ];

    expect(hasProjectFingerprintChanged(patched, expectedFromDisk)).toBe(false);
  });
});

describe("Integrity boundaries (prevent permanent circuit-breaking)", () => {
  it("only blocks on relevant transient readErrors and ignores untouched unrelated files", () => {
    const opts = {
      loadedSheetDirPrefixes: [normalizeSheetDirResPrefix("data/items")],
      loadedCsvResPaths: new Set(["res://localization/ui.csv"]),
      changedResPaths: new Set(["res://data/items/sword.tres"]),
    };

    expect(hasRelevantTransientReadError([], opts)).toBe(false);
    // Unrelated untouched files in other directories must NOT permanently block
    expect(
      hasRelevantTransientReadError(
        ["res://legacy/broken.tres", "res://legacy/old.csv"],
        opts
      )
    ).toBe(false);

    // Core project / script / loaded sheet / loaded csv / changed files DO block
    expect(hasRelevantTransientReadError(["res://project.godot"], opts)).toBe(true);
    expect(hasRelevantTransientReadError(["res://scripts/item.gd"], opts)).toBe(true);
    expect(hasRelevantTransientReadError(["res://localization/ui.csv"], opts)).toBe(true);
    expect(hasRelevantTransientReadError(["res://data/items/new.tres"], opts)).toBe(true);
    expect(
      hasRelevantTransientReadError(["res://other/changed.tres"], {
        ...opts,
        changedResPaths: new Set(["res://other/changed.tres"]),
      })
    ).toBe(true);
  });

  it("intercepts truncated/invalid .tres only for loaded rows or changed files", () => {
    const valid = '\uFEFF[gd_resource type="Resource" format=3]\n\n[resource]\n';
    expect(hasValidGdResourceHeader(valid)).toBe(true);
    expect(hasValidGdResourceHeader("")).toBe(false);
    expect(hasValidGdResourceHeader("not a tres file")).toBe(false);

    const opts = {
      loadedRowResPaths: new Set(["res://data/items/sword.tres"]),
      changedResPaths: new Set(["res://data/items/new_item.tres"]),
    };

    // Valid header -> never intercept
    expect(
      shouldInterceptInvalidTresFile("res://data/items/sword.tres", valid, opts)
    ).toBe(false);

    // Active loaded row truncated mid-write -> intercept!
    expect(
      shouldInterceptInvalidTresFile("res://data/items/sword.tres", "", opts)
    ).toBe(true);

    // Newly added/changed file truncated mid-write -> intercept!
    expect(
      shouldInterceptInvalidTresFile("res://data/items/new_item.tres", "[gd_res", opts)
    ).toBe(true);

    // Pre-existing untouched corrupt .tres -> do NOT permanently block!
    expect(
      shouldInterceptInvalidTresFile("res://data/items/legacy_corrupt.tres", "", opts)
    ).toBe(false);
  });
});

describe("createFocusRefreshScheduler (debounce, mutex, silent error)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces rapid Alt-Tab focus bursts into a single run", async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const scheduler = createFocusRefreshScheduler({ debounceMs: 150, run });

    scheduler.trigger();
    vi.advanceTimersByTime(80);
    scheduler.trigger();
    vi.advanceTimersByTime(80);
    scheduler.trigger();
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("skips re-entrant focus triggers while an async refresh is in flight", async () => {
    let resolveRun!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRun = resolve;
        })
    );
    const scheduler = createFocusRefreshScheduler({ debounceMs: 150, run });

    scheduler.trigger();
    await vi.advanceTimersByTimeAsync(150);
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.isInFlight()).toBe(true);

    // Re-entrant focus while in-flight is ignored
    scheduler.trigger();
    await vi.advanceTimersByTimeAsync(300);
    expect(run).toHaveBeenCalledTimes(1);

    resolveRun();
    await Promise.resolve();
    await Promise.resolve();
    expect(scheduler.isInFlight()).toBe(false);

    // Subsequent focus runs cleanly
    scheduler.trigger();
    await vi.advanceTimersByTimeAsync(150);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("silently swallows transient errors and releases the mutex", async () => {
    const run = vi.fn().mockRejectedValue(new Error("EBUSY file locked"));
    const scheduler = createFocusRefreshScheduler({ debounceMs: 100, run });

    scheduler.trigger();
    await vi.advanceTimersByTimeAsync(100);
    await Promise.resolve();
    await Promise.resolve();

    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.isInFlight()).toBe(false);
  });
});
