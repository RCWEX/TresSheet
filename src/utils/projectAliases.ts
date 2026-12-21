import { WorkspaceConfig } from "../types/workspace";

export type AliasNestedMap = Record<string, Record<string, string>>;
export type AliasByProjectMap = Record<string, AliasNestedMap>;

/**
 * Normalizes a Godot project root path into a stable cross-platform lookup key:
 * - trims surrounding whitespace
 * - converts backslashes to forward slashes
 * - collapses duplicate internal slashes (preserving leading `//` for UNC paths)
 * - strips trailing slashes
 * - lowercases for Windows case-insensitive path equivalence
 */
export function normalizeProjectPathKey(root: string): string {
  const trimmed = root.trim();
  if (!trimmed) return "";
  const forward = trimmed.replace(/\\/g, "/");
  const isUnc = forward.startsWith("//");
  const collapsed = isUnc
    ? "//" + forward.slice(2).replace(/\/+/g, "/")
    : forward.replace(/\/+/g, "/");
  const withoutTrailing = collapsed.replace(/\/+$/, "");
  return withoutTrailing.toLowerCase();
}

export function hasNonEmptyAliasMap(map?: AliasNestedMap): boolean {
  if (!map) return false;
  for (const clsMap of Object.values(map)) {
    if (!clsMap) continue;
    for (const val of Object.values(clsMap)) {
      if (typeof val === "string" && val.length > 0) {
        return true;
      }
    }
  }
  return false;
}

function cloneCleanedAliasMap(map?: AliasNestedMap): AliasNestedMap {
  const out: AliasNestedMap = {};
  if (!map) return out;
  for (const [clsName, clsMap] of Object.entries(map)) {
    if (!clsMap) continue;
    const cleanedCls: Record<string, string> = {};
    for (const [k, v] of Object.entries(clsMap)) {
      if (typeof v === "string" && v.length > 0) {
        cleanedCls[k] = v;
      }
    }
    if (Object.keys(cleanedCls).length > 0) {
      out[clsName] = cleanedCls;
    }
  }
  return out;
}

function mergeAliasMaps(
  base: AliasNestedMap | undefined,
  incoming: AliasNestedMap
): AliasNestedMap {
  const merged = cloneCleanedAliasMap(base);
  for (const [clsName, clsMap] of Object.entries(incoming)) {
    merged[clsName] = {
      ...(merged[clsName] ?? {}),
      ...clsMap,
    };
  }
  return merged;
}

/**
 * Normalizes all project keys in a per-project alias map so equivalent Windows paths
 * (different slash direction or casing) merge cleanly into a single entry.
 */
export function normalizeAliasByProjectMap(
  raw?: AliasByProjectMap
): AliasByProjectMap {
  const out: AliasByProjectMap = {};
  if (!raw) return out;
  for (const [rawKey, aliasMap] of Object.entries(raw)) {
    const key = normalizeProjectPathKey(rawKey);
    if (!key) continue;
    const cleaned = cloneCleanedAliasMap(aliasMap);
    if (Object.keys(cleaned).length === 0) continue;
    out[key] = mergeAliasMaps(out[key], cleaned);
  }
  return out;
}

export interface MigratedProjectAliasesResult {
  fieldAliasesByProject: AliasByProjectMap;
  groupAliasesByProject: AliasByProjectMap;
  /** Kept only when no project is open yet AND legacy global aliases are non-empty */
  legacyFieldAliases?: AliasNestedMap;
  /** Kept only when no project is open yet AND legacy global aliases are non-empty */
  legacyGroupAliases?: AliasNestedMap;
  migrated: boolean;
}

/**
 * Resolves per-project isolated alias maps and performs one-time backward-compatible
 * migration from legacy global `fieldAliases` / `groupAliases` into the first opened project.
 *
 * Rules:
 * - Normalizes existing per-project keys.
 * - If `projectRoot` is provided and the project does not yet have independent aliases,
 *   any non-empty legacy global aliases are migrated to that project and the legacy global
 *   keys are cleared so subsequent projects start clean.
 * - Empty legacy global objects are always cleaned up.
 * - If `projectRoot` is null and non-empty legacy global aliases exist, they are preserved
 *   temporarily until the user opens their first project.
 */
export function resolveProjectAliasesWithMigration(
  source: Pick<
    WorkspaceConfig,
    "fieldAliases" | "groupAliases" | "fieldAliasesByProject" | "groupAliasesByProject"
  >,
  projectRoot: string | null
): MigratedProjectAliasesResult {
  const fieldAliasesByProject = normalizeAliasByProjectMap(
    source.fieldAliasesByProject
  );
  const groupAliasesByProject = normalizeAliasByProjectMap(
    source.groupAliasesByProject
  );

  const legacyField = cloneCleanedAliasMap(source.fieldAliases);
  const legacyGroup = cloneCleanedAliasMap(source.groupAliases);
  const hasLegacyField = hasNonEmptyAliasMap(legacyField);
  const hasLegacyGroup = hasNonEmptyAliasMap(legacyGroup);

  if (!hasLegacyField && !hasLegacyGroup) {
    return {
      fieldAliasesByProject,
      groupAliasesByProject,
      migrated: false,
    };
  }

  const projectKey = projectRoot ? normalizeProjectPathKey(projectRoot) : "";
  if (!projectKey) {
    return {
      fieldAliasesByProject,
      groupAliasesByProject,
      legacyFieldAliases: hasLegacyField ? legacyField : undefined,
      legacyGroupAliases: hasLegacyGroup ? legacyGroup : undefined,
      migrated: false,
    };
  }

  const hasExistingProjectAliases =
    hasNonEmptyAliasMap(fieldAliasesByProject[projectKey]) ||
    hasNonEmptyAliasMap(groupAliasesByProject[projectKey]);

  let migrated = false;
  if (!hasExistingProjectAliases) {
    if (hasLegacyField) {
      fieldAliasesByProject[projectKey] = legacyField;
      migrated = true;
    }
    if (hasLegacyGroup) {
      groupAliasesByProject[projectKey] = legacyGroup;
      migrated = true;
    }
  }

  // Always clear legacy global keys once a project has been opened so they never leak to other projects
  return {
    fieldAliasesByProject,
    groupAliasesByProject,
    migrated,
  };
}
