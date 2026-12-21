export interface SplitGroupHierarchyLabel {
  /** Leading `@export_category` segment when the label contains `" / "`, otherwise `null`. */
  category: string | null;
  /** Trailing `@export_group` segment (or the entire label when single-level). */
  group: string;
}

/**
 * Splits a combined `"Category / Group"` header label into its leading category prefix
 * and trailing group leaf so the UI can distinguish hierarchy subtly without shrinking font size.
 */
export function splitGroupHierarchyLabel(
  label: string
): SplitGroupHierarchyLabel {
  const sepIdx = label.lastIndexOf(" / ");
  if (sepIdx <= 0) {
    return { category: null, group: label };
  }
  const category = label.slice(0, sepIdx).trim();
  const group = label.slice(sepIdx + 3).trim();
  if (!category || !group) {
    return { category: null, group: label };
  }
  return { category, group };
}

export interface GroupHeaderDisplay {
  /** Bright bold primary title placed right after the collapse chevron (Group name, custom name, or sole Category). */
  primaryTitle: string;
  /** Optional raw name displayed when a custom alias is set and `alias_with_raw` mode is active. */
  rawTitle: string | null;
  /** Optional `@export_category` badge shown as a subtle gray pill after the title & raw name, before `(n)`. */
  categoryBadge: string | null;
}

/**
 * Resolves the Group-first display structure for a collapsible group header:
 * - When both `@export_category` and `@export_group` exist (`"Category / Group"`), places the
 *   Group name (or user custom name) first so all group titles align vertically on the left,
 *   and carries the Category as a trailing pill badge before the field count `(n)`.
 * - When only `@export_category` (or only `@export_group`) exists, shows it directly as `primaryTitle`
 *   with no trailing category badge.
 */
export function resolveGroupHeaderDisplay(
  rawLabel: string,
  customGroupName: string
): GroupHeaderDisplay {
  const rawSplit = splitGroupHierarchyLabel(rawLabel);
  const trimmedCustom = customGroupName.trim();

  if (!trimmedCustom) {
    return {
      primaryTitle: rawSplit.group,
      rawTitle: null,
      categoryBadge: rawSplit.category,
    };
  }

  const customSplit = splitGroupHierarchyLabel(trimmedCustom);
  if (customSplit.category !== null) {
    return {
      primaryTitle: customSplit.group,
      rawTitle: rawLabel,
      categoryBadge: customSplit.category,
    };
  }

  return {
    primaryTitle: customSplit.group,
    rawTitle: rawSplit.category !== null ? rawSplit.group : rawLabel,
    categoryBadge: rawSplit.category,
  };
}

export interface FlattenedSubResourceHeaderDisplay {
  /** Bright bold primary title: custom name if set, otherwise the SubResource field name. */
  primaryTitle: string;
  /** Raw SubResource field name shown in `alias_with_raw` mode when a custom name is active. */
  rawTitle: string | null;
  /** Optional muted plain-text parent group label (e.g. `"Combat"`), shown as `· Combat` before `(n)`. */
  parentGroupLabel: string | null;
}

/**
 * Resolves the SubResource-field-first header layout for a flattened inline SubResource group:
 * - Places the SubResource field name (or its custom alias) first alongside a purple indicator dot.
 * - Places its owning parent group name after the field name as muted plain text (no pill border),
 *   keeping it visually distinct from `@export_category` rounded badges.
 */
export function resolveFlattenedSubResourceHeaderDisplay(
  fieldName: string,
  customName: string,
  parentGroupLabel: string | null | undefined
): FlattenedSubResourceHeaderDisplay {
  const trimmedCustom = customName.trim();
  const trimmedParent = parentGroupLabel?.trim() || "";

  if (!trimmedCustom || trimmedCustom === fieldName) {
    return {
      primaryTitle: fieldName,
      rawTitle: null,
      parentGroupLabel: trimmedParent || null,
    };
  }

  return {
    primaryTitle: trimmedCustom,
    rawTitle: fieldName,
    parentGroupLabel: trimmedParent || null,
  };
}

/**
 * Builds the `collapsedGroups` key used by DataGrid for a flattened SubResource group.
 */
export function buildFlattenedSubResourceGroupKey(
  sheetId: string,
  field: { name: string; category?: string; group?: string }
): string {
  const groupParts = [field.category, field.group].filter(Boolean);
  const baseGroupName = groupParts.length > 0 ? groupParts.join(" / ") : "";
  const flattenedGroupName = baseGroupName
    ? `${baseGroupName} › ${field.name}`
    : field.name;
  return `${sheetId}::${flattenedGroupName}`;
}
