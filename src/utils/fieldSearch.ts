export interface ParsedFieldSearch {
  isActive: boolean;
  mode: "field" | "group";
  /** Lowercased search term (with leading '#' stripped in prefix mode) */
  needle: string;
  /** Original-case trimmed display term (without leading '#') */
  displayTerm: string;
}

export interface SearchableFieldMeta {
  /** Unique key (equals fieldName for top-level fields, or parent.child for flattened SubResource fields) */
  key: string;
  /** Raw GDScript variable name */
  fieldName: string;
  /** Custom display alias (e.g. Chinese name), empty string if none */
  fieldAlias: string;
  /** Raw group name (e.g. "base", "combat", "Category / Group"), empty string if ungrouped */
  groupName: string;
  /** Custom group display alias, empty string if none */
  groupAlias: string;
}

/**
 * Parses the property search box input + inline '#' group toggle state.
 * - Default mode (toggle OFF, no leading '#'): matches property names (raw name & custom alias) only.
 * - Group mode (toggle ON, or input starts with '#'): matches group names (raw group & custom group alias) only.
 * - No automatic fallback is ever performed.
 */
export function parseFieldSearch(
  query: string,
  groupOnlyToggle: boolean
): ParsedFieldSearch {
  const trimmed = query.trim();
  if (!trimmed) {
    return {
      isActive: false,
      mode: groupOnlyToggle ? "group" : "field",
      needle: "",
      displayTerm: "",
    };
  }

  const startsWithHash = trimmed.startsWith("#");
  const mode: "field" | "group" =
    groupOnlyToggle || startsWithHash ? "group" : "field";
  const displayTerm = startsWithHash ? trimmed.slice(1).trim() : trimmed;
  const needle = displayTerm.toLowerCase();

  if (!needle) {
    return {
      isActive: false,
      mode,
      needle: "",
      displayTerm: "",
    };
  }

  return {
    isActive: true,
    mode,
    needle,
    displayTerm,
  };
}

export function matchesFieldSearchItem(
  item: SearchableFieldMeta,
  parsed: ParsedFieldSearch
): boolean {
  if (!parsed.isActive) return true;

  if (parsed.mode === "group") {
    if (!item.groupName && !item.groupAlias) return false;
    return (
      item.groupName.toLowerCase().includes(parsed.needle) ||
      item.groupAlias.toLowerCase().includes(parsed.needle)
    );
  }

  // Default property mode: strictly match property name (raw variable name, key path, or Chinese display alias).
  // Never match group name or docComment.
  return (
    item.fieldName.toLowerCase().includes(parsed.needle) ||
    item.key.toLowerCase().includes(parsed.needle) ||
    item.fieldAlias.toLowerCase().includes(parsed.needle)
  );
}
