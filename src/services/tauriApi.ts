import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import {
  BatchWriteResult,
  ConflictEntry,
  GodotProjectScanResult,
  ProjectFileStamp,
  TresFileEntry,
  WorkspaceConfig,
  WriteFileRequest,
} from "../types/workspace";
import {
  NATIVE_DIALOG_FOCUS_COOLDOWN_MS,
  nativeDialogFocusGuard,
} from "../utils/focusAutoRefresh";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export async function pickDirectoryDialog(
  title: string,
  defaultPath?: string
): Promise<string | null> {
  nativeDialogFocusGuard.beginNativeDialog();
  try {
    if (!isTauriRuntime()) {
      const manual = window.prompt(title, defaultPath ?? "");
      return manual && manual.trim() ? manual.trim() : null;
    }
    const selected = await open({
      directory: true,
      multiple: false,
      title,
      defaultPath,
    });
    if (typeof selected === "string") return selected;
    return null;
  } finally {
    nativeDialogFocusGuard.endNativeDialog(NATIVE_DIALOG_FOCUS_COOLDOWN_MS);
  }
}

let devFixtureCache: (GodotProjectScanResult & { tresFiles: TresFileEntry[] }) | null = null;

async function getDevFixtures() {
  if (!devFixtureCache) {
    const resp = await fetch("/__dev_fixtures__");
    devFixtureCache = await resp.json();
  }
  return devFixtureCache!;
}

export async function scanGodotProject(
  projectRoot: string
): Promise<GodotProjectScanResult> {
  if (import.meta.env.DEV && !isTauriRuntime()) {
    return getDevFixtures();
  }
  return invoke<GodotProjectScanResult>("scan_godot_project", { projectRoot });
}

export async function fingerprintGodotProject(
  projectRoot: string
): Promise<ProjectFileStamp[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<ProjectFileStamp[]>("fingerprint_godot_project", {
    projectRoot,
  });
}

export async function readTresFilesInDir(
  projectRoot: string,
  dirRelPath: string
): Promise<TresFileEntry[]> {
  if (import.meta.env.DEV && !isTauriRuntime()) {
    const data = await getDevFixtures();
    const prefix = dirRelPath ? `res://${dirRelPath.replace(/^\/+|\/+$/g, "")}/` : "res://";
    return data.tresFiles
      .filter((f) => f.resPath.startsWith(prefix))
      .map((f) => ({
        ...f,
        relToDir: f.resPath.slice(prefix.length),
      }));
  }
  return invoke<TresFileEntry[]>("read_tres_files_in_dir", {
    projectRoot,
    dirRelPath,
  });
}

export async function readProjectTresText(
  projectRoot: string | null,
  resPath: string
): Promise<string | null> {
  if (!projectRoot || !resPath) return null;
  try {
    if (import.meta.env.DEV && !isTauriRuntime()) {
      const data = await getDevFixtures();
      const hit = data.tresFiles.find((f) => f.resPath === resPath);
      return hit ? hit.content : null;
    }
    const rel = resPath.replace(/^res:\/\//, "").replace(/^[/\\]+/, "");
    if (!rel) return null;
    const sep = projectRoot.includes("\\") ? "\\" : "/";
    const absPath = `${projectRoot.replace(/[\\/]+$/, "")}${sep}${rel.replace(/\//g, sep)}`;
    const res = await invoke<{
      absPath: string;
      content: string;
      mtimeMs: number;
    }>("read_text_file", { absPath });
    return res.content;
  } catch {
    return null;
  }
}

export async function listSubdirectories(
  projectRoot: string
): Promise<string[]> {
  if (import.meta.env.DEV && !isTauriRuntime()) {
    return ["", "data", "data/items", "data/units", "data/effects"];
  }
  return invoke<string[]>("list_subdirectories", { projectRoot });
}

export async function readTextFile(
  absPath: string
): Promise<{ absPath: string; content: string; mtimeMs: number }> {
  return invoke<{ absPath: string; content: string; mtimeMs: number }>(
    "read_text_file",
    { absPath }
  );
}

export async function checkFileMtimes(
  items: { absPath: string; expectedMtimeMs: number }[]
): Promise<ConflictEntry[]> {
  if (!isTauriRuntime()) return [];
  return invoke<ConflictEntry[]>("check_file_mtimes", { items });
}

export async function writeFilesAtomic(
  files: WriteFileRequest[],
  forceOverwrite: boolean,
  projectRoot?: string | null
): Promise<BatchWriteResult> {
  return invoke<BatchWriteResult>("write_files_atomic", {
    files,
    forceOverwrite,
    projectRoot: projectRoot ?? null,
  });
}

export async function loadWorkspaceConfig(): Promise<WorkspaceConfig | null> {
  if (!isTauriRuntime()) {
    const raw = localStorage.getItem("tressheet_workspace");
    return raw ? (JSON.parse(raw) as WorkspaceConfig) : null;
  }
  const raw = await invoke<string | null>("load_workspace_config");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WorkspaceConfig;
  } catch {
    return null;
  }
}

export async function saveWorkspaceConfig(
  config: WorkspaceConfig
): Promise<void> {
  const json = JSON.stringify(config, null, 2);
  if (!isTauriRuntime()) {
    localStorage.setItem("tressheet_workspace", json);
    return;
  }
  await invoke("save_workspace_config", { configJson: json });
}

export async function setWindowTitle(title: string): Promise<void> {
  document.title = title;
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setTitle(title);
  } catch {
    // Ignore if unavailable
  }
}

export async function setWebviewZoom(scale: number): Promise<void> {
  const clamped = Math.max(0.5, Math.min(2.5, scale));
  if (!isTauriRuntime()) {
    document.documentElement.style.fontSize = `${Math.round(clamped * 16)}px`;
    return;
  }
  await invoke("set_webview_zoom", { scale: clamped });
}

export async function listenCloseRequested(
  handler: () => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen("tressheet://close-requested", () => {
    handler();
  });
}

export async function setCloseGuardReady(ready: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_close_guard_ready", { ready });
}

export async function forceCloseWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  await invoke("force_close_window");
}

const imageDataUrlCache = new Map<string, Promise<string | null>>();

export function clearImageCache(): void {
  imageDataUrlCache.clear();
}

export function loadProjectImageDataUrl(
  projectRoot: string | null,
  resPath: string
): Promise<string | null> {
  if (!projectRoot || !resPath) return Promise.resolve(null);
  const cacheKey = `${projectRoot}::${resPath}`;
  const cached = imageDataUrlCache.get(cacheKey);
  if (cached) return cached;

  const promise = (async () => {
    try {
      if (import.meta.env.DEV && !isTauriRuntime()) {
        const resp = await fetch(
          `/__dev_image__?resPath=${encodeURIComponent(resPath)}`
        );
        if (!resp.ok) return null;
        const json = (await resp.json()) as { dataUrl?: string };
        return json.dataUrl ?? null;
      }
      return await invoke<string>("read_project_image_data_url", {
        projectRoot,
        resPath,
      });
    } catch {
      return null;
    }
  })();

  imageDataUrlCache.set(cacheKey, promise);
  return promise;
}
