// Godot 4 UID generator & ID helpers

const BASE36_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Generates a Godot 4 compatible uid:// string (12-13 lowercase base36 chars).
 */
export function generateGodotUid(): string {
  let out = "uid://";
  const len = 12;
  const randomValues = new Uint32Array(len);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(randomValues);
  } else {
    for (let i = 0; i < len; i++) {
      randomValues[i] = Math.floor(Math.random() * 0xffffffff);
    }
  }
  for (let i = 0; i < len; i++) {
    out += BASE36_CHARS[randomValues[i] % BASE36_CHARS.length];
  }
  return out;
}

/**
 * Generates a short 5-char random suffix like Godot 4 uses for SubResource / ExtResource IDs
 * e.g. "Resource_k5frm" or "3_a7b2c"
 */
export function randomIdSuffix(len = 5): string {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += BASE36_CHARS[Math.floor(Math.random() * BASE36_CHARS.length)];
  }
  return out;
}

export function generateUniqueSubResourceId(
  typeName: string,
  existingIds: Set<string>
): string {
  const safeType = typeName.replace(/[^A-Za-z0-9_]/g, "") || "Resource";
  for (let attempt = 0; attempt < 200; attempt++) {
    const candidate = `${safeType}_${randomIdSuffix(5)}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `${safeType}_${Date.now().toString(36)}`;
}

export function generateUniqueExtResourceId(existingIds: Set<string>): string {
  // Find max numeric prefix
  let maxNum = 0;
  for (const id of existingIds) {
    const m = /^(\d+)_/.exec(id);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  const nextNum = maxNum + 1;
  for (let attempt = 0; attempt < 200; attempt++) {
    const candidate = `${nextNum}_${randomIdSuffix(5)}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `${nextNum}_${Date.now().toString(36)}`;
}

/**
 * Extracts `uid://...` from a `.uid` sidecar file's text content.
 */
export function parseUidFileContent(content: string): string | undefined {
  const m = /uid:\/\/[a-zA-Z0-9]+/.exec(content);
  return m ? m[0] : undefined;
}
