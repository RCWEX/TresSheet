// Core types for GDScript schema indexing and lossless Godot 4 .tres AST

export interface GdEnumOption {
  name: string;
  value: number;
}

export interface GdEnumDef {
  name: string;
  fullName: string; // e.g. "ResourceDefinitions.ResourceType" or "BuildingData.PlacementRequirement"
  values: GdEnumOption[];
}

export interface GdExportRange {
  min: number;
  max: number;
  step?: number;
  hints: string[];
}

export type GdFieldKind =
  | "int"
  | "float"
  | "bool"
  | "String"
  | "StringName"
  | "Vector2"
  | "Vector2i"
  | "Color"
  | "enum"
  | "flags"
  | "file"
  | "ext_resource"
  | "sub_resource"
  | "array"
  | "dictionary"
  | "readonly";

export interface GdFieldDef {
  name: string;
  rawType: string;
  kind: GdFieldKind;
  elementKind?: GdFieldKind;
  elementRawType?: string;
  /** Resolved key metadata for Godot 4.4+ typed `Dictionary[K, V]` */
  keyKind?: GdFieldKind;
  keyRawType?: string;
  keyEnumRef?: string;
  keyResourceType?: string;
  /** Resolved value metadata for Godot 4.4+ typed `Dictionary[K, V]` */
  valueKind?: GdFieldKind;
  valueRawType?: string;
  valueEnumRef?: string;
  valueResourceType?: string;
  valueElementKind?: GdFieldKind;
  valueElementRawType?: string;
  /** Resolved class name for sub_resource / ext_resource (or array element) */
  resourceType?: string;
  /** Resolved enum fullName (e.g. "ResourceDefinitions.ResourceType") */
  enumRef?: string;
  /** Inline options from @export_enum or @export_flags */
  inlineEnumOptions?: GdEnumOption[];
  range?: GdExportRange;
  fileFilters?: string[];
  multiline?: boolean;
  category?: string;
  group?: string;
  subgroup?: string;
  defaultExpr?: string;
  defaultValue?: TresValue;
  docComment?: string;
  definedIn: string;
}

export interface GdClassDef {
  className: string;
  extendsName: string;
  resPath: string; // e.g. "res://game/entity/building/building_data.gd"
  uid?: string; // e.g. "uid://dfd1h3osnpjq7"
  ownFields: GdFieldDef[];
  allFields: GdFieldDef[];
  enums: Record<string, GdEnumDef>;
  isResource: boolean;
  /** True when the script class is declared with `@abstract` and cannot be directly instantiated */
  isAbstract?: boolean;
  /** Direct + transitive subclasses (class names, sorted) */
  subclasses: string[];
}

export interface GdScriptFileInput {
  resPath: string;
  content: string;
  uid?: string;
}

export interface GdProjectIndex {
  classes: Record<string, GdClassDef>;
  classesByPath: Record<string, GdClassDef>;
  classesByUid: Record<string, GdClassDef>;
  enums: Record<string, GdEnumDef>;
  uidsByPath: Record<string, string>;
  pathsByUid: Record<string, string>;
  /** All scanned project files as res:// paths */
  projectFiles: string[];
  /** Map from res:// path of a .tres to its script_class (when known) */
  tresScriptClasses: Record<string, string>;
  /** Map from res:// path of a .tres to its built-in [gd_resource type="..."] (when known) */
  tresResourceTypes?: Record<string, string>;
}

// ---------------- Lossless .tres AST ----------------

export type TresTypedElement =
  | { kind: "builtin"; name: string } // e.g. int, String, Vector2i, Array, Texture2D, Resource, Variant
  | { kind: "ext_resource"; id: string }; // e.g. ExtResource("2_l4goe")

export type TresTypedArrayElement = TresTypedElement;

export type TresValue =
  | { kind: "null" }
  | { kind: "bool"; value: boolean }
  | { kind: "int"; value: number; raw?: string }
  | { kind: "float"; value: number; raw?: string }
  | { kind: "string"; value: string }
  | { kind: "string_name"; value: string }
  | { kind: "vector2"; x: number; y: number }
  | { kind: "vector2i"; x: number; y: number }
  | { kind: "color"; r: number; g: number; b: number; a: number; raw?: string }
  | { kind: "ext_resource"; id: string }
  | { kind: "sub_resource"; id: string }
  | { kind: "array"; items: TresValue[] }
  | { kind: "typed_array"; elementType: TresTypedArrayElement; items: TresValue[] }
  | { kind: "dict"; entries: { key: TresValue; value: TresValue }[] }
  | {
      kind: "typed_dict";
      keyType: TresTypedElement;
      valueType: TresTypedElement;
      entries: { key: TresValue; value: TresValue }[];
    }
  | { kind: "raw"; text: string };

export interface TresProperty {
  key: string;
  value: TresValue;
  /** Original raw expression text (used when unmodified to guarantee zero-diff) */
  rawValue?: string;
  /** Marked true when edited programmatically */
  modified?: boolean;
}

export interface TresExtResource {
  type: string;
  uid?: string;
  path: string;
  id: string;
  extraAttrs?: Record<string, string>;
}

export interface TresSubResource {
  type: string;
  id: string;
  extraAttrs?: Record<string, string>;
  properties: TresProperty[];
}

export interface TresHeader {
  type: string;
  scriptClass?: string;
  loadSteps?: number;
  format: number;
  uid?: string;
  extraAttrs: Record<string, string>;
}

export interface TresDocument {
  header: TresHeader;
  extResources: TresExtResource[];
  subResources: TresSubResource[];
  resource: {
    properties: TresProperty[];
  };
  lineEnding: "\n" | "\r\n";
}
