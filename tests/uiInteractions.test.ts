import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import {
  createSubResourceForClass,
  getSubResourceClassChoices,
  resolveSingleSubResourceCellMode,
  resolveSubResourceClass,
} from "../src/godot/subResourceOps";
import { summarizeSubResource } from "../src/components/CellEditor";
import {
  isTresResourcePath,
  resolveJumpableTresSheet,
} from "../src/utils/sheetNavigation";
import { LoadedTresRow, SheetConfig } from "../src/types/workspace";
import { GdFieldDef } from "../src/godot/types";
import {
  clampSidebarWidth,
  resolveSheetDisplayName,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "../src/types/workspace";
import {
  buildFlattenedSubResourceGroupKey,
  resolveFlattenedSubResourceHeaderDisplay,
  resolveGroupHeaderDisplay,
  splitGroupHierarchyLabel,
} from "../src/utils/groupLabel";
import { createBackdropDismissController } from "../src/utils/modalBackdrop";
import {
  computeAnchoredPopoverLayout,
  computeFixedPopoverLayout,
  isInsideOwnedPopover,
  shouldDismissPopoverOnScroll,
} from "../src/utils/pickerLayout";
import {
  HistoryEntry,
  popCoalescedHistoryEntry,
  pushOrMergeHistoryEntry,
} from "../src/utils/editHistory";
import { resolveGlobalUndoTargetAction } from "../src/utils/editableTarget";
import {
  filterValidFlattenedFields,
  isFieldFlattenable,
  removeSheetFlattenedFields,
  sanitizeFlattenedFieldsBySheet,
  setSheetFlattenedField,
} from "../src/utils/flattenedFields";
import { updateFlattenedDictEntryKey } from "../src/godot/typedDictOps";
import { TresDocument } from "../src/godot/types";

describe("ExtResourcePicker fixed panel layout (no collapse during search)", () => {
  it("locks panel height to defaultHeight and tightens width to 288~300px below trigger", () => {
    const layout = computeFixedPopoverLayout(
      { top: 120, bottom: 146, left: 200, width: 180 },
      1440,
      900
    );
    expect(layout.placement).toBe("below");
    expect(layout.top).toBe(150);
    expect(layout.left).toBe(200);
    expect(layout.width).toBe(288);
    expect(layout.height).toBe(320);

    // Wide trigger still caps at 300px so picker avoids trailing blank space
    const wideTriggerLayout = computeFixedPopoverLayout(
      { top: 120, bottom: 146, left: 200, width: 420 },
      1440,
      900
    );
    expect(wideTriggerLayout.width).toBe(300);
  });

  it("flips above trigger with the exact same fixed height when space below is insufficient", () => {
    const layout = computeFixedPopoverLayout(
      { top: 760, bottom: 786, left: 200, width: 180 },
      1440,
      900
    );
    expect(layout.placement).toBe("above");
    expect(layout.height).toBe(320);
    expect(layout.top).toBe(760 - 4 - 320);
  });

  it("caps fixed height cleanly inside small viewports and clamps horizontal overflow", () => {
    const smallViewportLayout = computeFixedPopoverLayout(
      { top: 200, bottom: 226, left: 1200, width: 180 },
      1280,
      420
    );
    expect(smallViewportLayout.height).toBeGreaterThanOrEqual(160);
    expect(smallViewportLayout.height).toBeLessThanOrEqual(420 - 24);
    expect(smallViewportLayout.left + smallViewportLayout.width).toBeLessThanOrEqual(
      1280 - 12
    );
    expect(smallViewportLayout.top).toBeGreaterThanOrEqual(12);
    expect(
      smallViewportLayout.top + smallViewportLayout.height
    ).toBeLessThanOrEqual(420 - 12);
  });

  it("dismisses popover on external scroll events but keeps it open for internal list scroll", () => {
    const internalList = {} as EventTarget;
    const externalGrid = {} as EventTarget;
    const popoverMock = {
      contains: (node: Node) => (node as unknown) === internalList,
    };

    expect(shouldDismissPopoverOnScroll(internalList, popoverMock)).toBe(false);
    expect(shouldDismissPopoverOnScroll(externalGrid, popoverMock)).toBe(true);
    expect(shouldDismissPopoverOnScroll(null, popoverMock)).toBe(true);
    expect(shouldDismissPopoverOnScroll(internalList, null)).toBe(true);
  });

  it("constrains height tightly above trigger without overlapping when both above and below space are tight", () => {
    // viewportHeight=300, trigger at 160..186 => spaceBelow=98, spaceAbove=144 (< minHeight 160)
    const tightAbove = computeFixedPopoverLayout(
      { top: 160, bottom: 186, left: 100, width: 180 },
      1280,
      300
    );
    expect(tightAbove.placement).toBe("above");
    expect(tightAbove.height).toBe(144);
    expect(tightAbove.top).toBe(12);
    expect(tightAbove.top + tightAbove.height).toBe(156); // 4px gap above trigger top 160
  });

  it("computes anchored popover flip-upward and maxHeight for variable-height popovers", () => {
    const flipped = computeAnchoredPopoverLayout(
      { top: 520, bottom: 546, left: 900, width: 180 },
      1024,
      600,
      { width: 320, preferredHeight: 270, maxHeight: 460 }
    );
    expect(flipped.placement).toBe("above");
    expect(flipped.bottom).toBe(600 - 520 + 4);
    expect(flipped.top).toBeUndefined();
    expect(flipped.left).toBe(1024 - 320 - 8);
    expect(flipped.maxHeight).toBeLessThanOrEqual(520 - 12);
  });

  it("recognizes nested portal targets owned by parent popover ID so nested enum selection is not dismissed", () => {
    const insideTarget = {
      closest: (sel: string) =>
        sel === '[data-owner-popover="array-pop-1"]' ? ({} as Element) : null,
    } as unknown as EventTarget;
    const outsideTarget = {
      closest: () => null,
    } as unknown as EventTarget;
    const emptyBox = { contains: () => false };

    expect(
      isInsideOwnedPopover(insideTarget, emptyBox, emptyBox, "array-pop-1")
    ).toBe(true);
    expect(
      isInsideOwnedPopover(outsideTarget, emptyBox, emptyBox, "array-pop-1")
    ).toBe(false);
    expect(
      isInsideOwnedPopover(insideTarget, emptyBox, emptyBox, "other-pop")
    ).toBe(false);
  });
});

describe("Modal backdrop dismiss controller (prevents drag-select dismissal)", () => {
  it("dismisses only when both mousedown and mouseup/click occur directly on backdrop", () => {
    const ctrl = createBackdropDismissController();

    ctrl.handleMouseDown(true, 0);
    ctrl.handleMouseUp(true, 0);
    expect(ctrl.handleClick(true)).toBe(true);
  });

  it("does NOT dismiss when dragging text from an input inside the modal and releasing on backdrop", () => {
    const ctrl = createBackdropDismissController();

    // Pointer starts inside dialog input (isDirectBackdrop = false), releases outside on backdrop
    ctrl.handleMouseDown(false, 0);
    ctrl.handleMouseUp(true, 0);
    expect(ctrl.handleClick(true)).toBe(false);
  });

  it("does NOT dismiss when pressing on backdrop and dragging into the modal before releasing", () => {
    const ctrl = createBackdropDismissController();

    ctrl.handleMouseDown(true, 0);
    ctrl.handleMouseUp(false, 0);
    expect(ctrl.handleClick(true)).toBe(false);
  });

  it("ignores right-click, inside clicks, and disabled state", () => {
    const ctrl = createBackdropDismissController();

    // Right click on backdrop
    ctrl.handleMouseDown(true, 2);
    ctrl.handleMouseUp(true, 2);
    expect(ctrl.handleClick(true)).toBe(false);

    // Click inside modal
    ctrl.handleMouseDown(false, 0);
    ctrl.handleMouseUp(false, 0);
    expect(ctrl.handleClick(false)).toBe(false);

    // Disabled (e.g. CloseConfirmModal while saving)
    ctrl.handleMouseDown(true, 0);
    ctrl.handleMouseUp(true, 0);
    expect(ctrl.handleClick(true, false)).toBe(false);
  });
});

describe("Single Resource cell interaction mode (ExtResource inline picker vs inline SubResource drawer)", () => {
  const index = buildGdProjectIndex([
    {
      resPath: "res://scripts/equipment_data.gd",
      uid: "uid://equip",
      content: `
class_name EquipmentData
extends Resource

@export var display_name: String = ""
@export var attack: int = 10
@export var weight: float = 1.0
`,
    },
    {
      resPath: "res://scripts/damage_profile.gd",
      uid: "uid://dmgprof",
      content: `
class_name DamageProfile
extends Resource

@export var base_damage: int = 20
@export var crit_rate: float = 0.1
@export var armor_pen: float = 0.0
`,
    },
    {
      resPath: "res://scripts/cost_pair.gd",
      uid: "uid://costpair",
      content: `
class_name CostPair
extends Resource

@export var label: String = "Gold"
@export var amount: int = 50
`,
    },
    {
      resPath: "res://scripts/effect_base.gd",
      uid: "uid://effbase",
      content: `
class_name EffectBase
extends Resource

@export var power: int = 1
`,
    },
    {
      resPath: "res://scripts/burn_effect.gd",
      uid: "uid://effburn",
      content: `
class_name BurnEffect
extends EffectBase

@export var ticks: int = 3
`,
    },
    {
      resPath: "res://scripts/unit_data.gd",
      uid: "uid://unit",
      content: `
class_name UnitData
extends Resource

@export var weapon: EquipmentData
@export var damage_profile: DamageProfile
@export var cost: CostPair
@export var effect: EffectBase
@export var generic_res: Resource
`,
    },
  ]);

  const unitCls = index.classes["UnitData"];
  const field = (name: string): GdFieldDef => {
    const f = unitCls.allFields.find((x) => x.name === name);
    if (!f) throw new Error(`Missing field ${name}`);
    return f;
  };

  it("uses inline ExtResourcePicker for ext_resource values and null/empty custom Resource fields", () => {
    // External .tres reference -> inline_ext_picker (no right drawer)
    expect(
      resolveSingleSubResourceCellMode(
        field("weapon"),
        { kind: "ext_resource", id: "2_sword" },
        index
      )
    ).toBe("inline_ext_picker");

    // Even a 2-field Resource class holding an ext_resource -> inline_ext_picker
    expect(
      resolveSingleSubResourceCellMode(
        field("cost"),
        { kind: "ext_resource", id: "3_cost" },
        index
      )
    ).toBe("inline_ext_picker");

    // Empty / null custom Resource field -> inline_ext_picker (with option to create inline SubResource)
    expect(
      resolveSingleSubResourceCellMode(field("weapon"), undefined, index)
    ).toBe("inline_ext_picker");
    expect(
      resolveSingleSubResourceCellMode(
        field("damage_profile"),
        { kind: "null" },
        index
      )
    ).toBe("inline_ext_picker");
    expect(
      resolveSingleSubResourceCellMode(field("cost"), { kind: "null" }, index)
    ).toBe("inline_ext_picker");
  });

  it("preserves right-drawer and 2-field inline editor behavior for existing inline SubResources", () => {
    expect(
      resolveSingleSubResourceCellMode(
        field("damage_profile"),
        { kind: "sub_resource", id: "Resource_dp1" },
        index
      )
    ).toBe("sub_resource_drawer");

    expect(
      resolveSingleSubResourceCellMode(
        field("cost"),
        { kind: "sub_resource", id: "Resource_c1" },
        index,
        true
      )
    ).toBe("inline_two_field");

    expect(
      resolveSingleSubResourceCellMode(
        field("cost"),
        { kind: "sub_resource", id: "Resource_c1" },
        index,
        false
      )
    ).toBe("sub_resource_drawer");
  });

  it("resolves allowed inline SubResource class choices for concrete, polymorphic, and generic Resource fields", () => {
    expect(getSubResourceClassChoices("DamageProfile", index)).toEqual([
      "DamageProfile",
    ]);
    expect(getSubResourceClassChoices("EffectBase", index)).toEqual([
      "EffectBase",
      "BurnEffect",
    ]);
    expect(getSubResourceClassChoices("Resource", index)).toEqual([
      "BurnEffect",
      "CostPair",
      "DamageProfile",
      "EffectBase",
      "EquipmentData",
      "UnitData",
    ]);
    expect(getSubResourceClassChoices("UnknownType", index)).toEqual([]);
    expect(getSubResourceClassChoices(undefined, index)).toEqual([]);
  });
});

describe("Sidebar width clamping, sheet rename fallback, and Group-first header layout", () => {
  it("clamps sidebar width between 156px and 360px with a compact default", () => {
    expect(SIDEBAR_MIN_WIDTH).toBe(156);
    expect(SIDEBAR_MAX_WIDTH).toBe(360);
    expect(SIDEBAR_DEFAULT_WIDTH).toBeGreaterThanOrEqual(SIDEBAR_MIN_WIDTH);
    expect(SIDEBAR_DEFAULT_WIDTH).toBeLessThan(240);

    expect(clampSidebarWidth(undefined)).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(clampSidebarWidth(120)).toBe(156);
    expect(clampSidebarWidth(160)).toBe(160);
    expect(clampSidebarWidth(245.6)).toBe(246);
    expect(clampSidebarWidth(500)).toBe(360);
  });

  it("restores default Resource className when sheet rename draft is empty or whitespace", () => {
    expect(resolveSheetDisplayName("", "BuildingData")).toBe("BuildingData");
    expect(resolveSheetDisplayName("   \t  ", "UnitTypeData")).toBe(
      "UnitTypeData"
    );
    expect(resolveSheetDisplayName("  建筑配置表  ", "BuildingData")).toBe(
      "建筑配置表"
    );
  });

  it("splits combined Category / Group labels cleanly while keeping single-level labels intact", () => {
    expect(splitGroupHierarchyLabel("Combat / Damage")).toEqual({
      category: "Combat",
      group: "Damage",
    });
    expect(splitGroupHierarchyLabel("Stats / Defense / Armor")).toEqual({
      category: "Stats / Defense",
      group: "Armor",
    });
    expect(splitGroupHierarchyLabel("Basic")).toEqual({
      category: null,
      group: "Basic",
    });
    expect(splitGroupHierarchyLabel("Combat / ")).toEqual({
      category: null,
      group: "Combat / ",
    });
  });

  it("places Group (or custom name) first and Category as trailing badge when both exist", () => {
    // Both Category and Group, no custom alias
    expect(resolveGroupHeaderDisplay("Combat / Damage", "")).toEqual({
      primaryTitle: "Damage",
      rawTitle: null,
      categoryBadge: "Combat",
    });

    // Both Category and Group + custom alias preserves Category pill badge
    expect(resolveGroupHeaderDisplay("Combat / Damage", "伤害配置")).toEqual({
      primaryTitle: "伤害配置",
      rawTitle: "Damage",
      categoryBadge: "Combat",
    });

    // Only Category (or only Group) promotes it directly to primaryTitle with no badge
    expect(resolveGroupHeaderDisplay("Combat", "")).toEqual({
      primaryTitle: "Combat",
      rawTitle: null,
      categoryBadge: null,
    });
    expect(resolveGroupHeaderDisplay("Combat", "战斗")).toEqual({
      primaryTitle: "战斗",
      rawTitle: "Combat",
      categoryBadge: null,
    });
  });

  it("places flattened SubResource field name (or custom alias) first with muted parent group suffix", () => {
    expect(
      resolveFlattenedSubResourceHeaderDisplay("primary_attack", "", "Combat")
    ).toEqual({
      primaryTitle: "primary_attack",
      rawTitle: null,
      parentGroupLabel: "Combat",
    });

    expect(
      resolveFlattenedSubResourceHeaderDisplay(
        "primary_attack",
        "主攻击",
        "Combat"
      )
    ).toEqual({
      primaryTitle: "主攻击",
      rawTitle: "primary_attack",
      parentGroupLabel: "Combat",
    });

    expect(
      resolveFlattenedSubResourceHeaderDisplay("primary_attack", "", null)
    ).toEqual({
      primaryTitle: "primary_attack",
      rawTitle: null,
      parentGroupLabel: null,
    });

    expect(
      resolveFlattenedSubResourceHeaderDisplay(
        "primary_attack",
        "primary_attack",
        "Battle / Combat"
      )
    ).toEqual({
      primaryTitle: "primary_attack",
      rawTitle: null,
      parentGroupLabel: "Battle / Combat",
    });
  });

  it("builds consistent flattened SubResource group keys for force-expand on flatten", () => {
    expect(
      buildFlattenedSubResourceGroupKey("sheet_1", { name: "equipment" })
    ).toBe("sheet_1::equipment");
    expect(
      buildFlattenedSubResourceGroupKey("sheet_1", {
        name: "equipment",
        group: "Combat",
      })
    ).toBe("sheet_1::Combat › equipment");
    expect(
      buildFlattenedSubResourceGroupKey("sheet_1", {
        name: "equipment",
        category: "Stats",
        group: "Combat",
      })
    ).toBe("sheet_1::Stats / Combat › equipment");
  });

  it("coalesces live multiline keystrokes into one undo entry and cleanly reverts on Esc", () => {
    const makeDoc = (text: string): TresDocument => ({
      header: { type: "Resource", format: 3, rawHeaderLine: "[gd_resource type=\"Resource\" format=3]" },
      extResources: [],
      subResources: [],
      resource: {
        properties: [{ key: "description", value: { kind: "string", value: text } }],
      },
    });

    const doc0 = makeDoc("initial");
    const doc1 = makeDoc("initial\nline2");
    const doc2 = makeDoc("initial\nline2\nline3");

    let stack: HistoryEntry[] = [];

    // First live keystroke starts coalesced session
    const r1 = pushOrMergeHistoryEntry(stack, {
      sheetId: "sheet_1",
      mergeKey: "multiline:sheet_1:10",
      changes: [
        {
          rowResPath: "res://items/a.tres",
          beforeDoc: doc0,
          afterDoc: doc1,
          beforeDirtyFields: [],
          afterDirtyFields: ["description"],
        },
      ],
    });
    expect(r1.merged).toBe(false);
    expect(r1.nextStack).toHaveLength(1);
    stack = r1.nextStack;

    // Subsequent live keystroke merges into the exact same entry preserving original beforeDoc
    const r2 = pushOrMergeHistoryEntry(stack, {
      sheetId: "sheet_1",
      mergeKey: "multiline:sheet_1:10",
      changes: [
        {
          rowResPath: "res://items/a.tres",
          beforeDoc: doc1,
          afterDoc: doc2,
          beforeDirtyFields: ["description"],
          afterDirtyFields: ["description"],
        },
      ],
    });
    expect(r2.merged).toBe(true);
    expect(r2.nextStack).toHaveLength(1);
    expect(r2.nextStack[0].changes[0].beforeDoc).toBe(doc0);
    expect(r2.nextStack[0].changes[0].afterDoc).toBe(doc2);
    stack = r2.nextStack;

    // New edit session with a different mergeKey creates a separate undo entry
    const doc3 = makeDoc("second session");
    const r3 = pushOrMergeHistoryEntry(stack, {
      sheetId: "sheet_1",
      mergeKey: "multiline:sheet_1:11",
      changes: [
        {
          rowResPath: "res://items/a.tres",
          beforeDoc: doc2,
          afterDoc: doc3,
          beforeDirtyFields: ["description"],
          afterDirtyFields: ["description"],
        },
      ],
    });
    expect(r3.merged).toBe(false);
    expect(r3.nextStack).toHaveLength(2);

    // Esc revert pops only the matching active session and exposes its original beforeDoc
    expect(popCoalescedHistoryEntry(r3.nextStack, "multiline:sheet_1:10")).toBeNull();
    const popped = popCoalescedHistoryEntry(r3.nextStack, "multiline:sheet_1:11");
    expect(popped).not.toBeNull();
    expect(popped!.entry.changes[0].beforeDoc).toBe(doc2);
    expect(popped!.nextStack).toHaveLength(1);
    expect(popped!.nextStack[0].changes[0].beforeDoc).toBe(doc0);
    expect(popped!.nextStack[0].changes[0].afterDoc).toBe(doc2);
  });
});

describe("Global Undo/Redo target resolution for clean vs modified draft inputs", () => {
  const makeEl = (
    tagName: string,
    opts?: {
      type?: string;
      dataset?: Record<string, string | undefined>;
      isContentEditable?: boolean;
    }
  ): Element =>
    ({
      tagName,
      type: opts?.type,
      dataset: opts?.dataset ?? {},
      isContentEditable: opts?.isContentEditable ?? false,
    }) as unknown as Element;

  it("allows global Undo/Redo on non-text elements, checkboxes, buttons, and IME proxy", () => {
    expect(resolveGlobalUndoTargetAction(null)).toBe("allow");
    expect(resolveGlobalUndoTargetAction(makeEl("BODY"))).toBe("allow");
    expect(resolveGlobalUndoTargetAction(makeEl("BUTTON"))).toBe("allow");
    expect(
      resolveGlobalUndoTargetAction(makeEl("INPUT", { type: "checkbox" }))
    ).toBe("allow");
    expect(
      resolveGlobalUndoTargetAction(makeEl("INPUT", { type: "button" }))
    ).toBe("allow");
    expect(
      resolveGlobalUndoTargetAction(makeEl("INPUT", { type: "color" }))
    ).toBe("allow");
    expect(
      resolveGlobalUndoTargetAction(
        makeEl("INPUT", { type: "text", dataset: { imeProxy: "true" } })
      )
    ).toBe("allow");
  });

  it("returns blur_and_allow for unmodified managed draft inputs and textareas", () => {
    expect(
      resolveGlobalUndoTargetAction(
        makeEl("INPUT", {
          type: "text",
          dataset: { dictKeyInput: "true", draftClean: "true" },
        })
      )
    ).toBe("blur_and_allow");
    expect(
      resolveGlobalUndoTargetAction(
        makeEl("INPUT", {
          type: "text",
          dataset: { draftInput: "true", draftClean: "true" },
        })
      )
    ).toBe("blur_and_allow");
    expect(
      resolveGlobalUndoTargetAction(
        makeEl("TEXTAREA", {
          dataset: { draftInput: "true", draftClean: "true" },
        })
      )
    ).toBe("blur_and_allow");
  });

  it("blocks global Undo/Redo once user has typed in draft input or focused regular search/modal inputs", () => {
    expect(
      resolveGlobalUndoTargetAction(
        makeEl("INPUT", {
          type: "text",
          dataset: { dictKeyInput: "true" },
        })
      )
    ).toBe("block");
    expect(
      resolveGlobalUndoTargetAction(
        makeEl("INPUT", {
          type: "text",
          dataset: { draftInput: "true", draftClean: "false" },
        })
      )
    ).toBe("block");
    expect(
      resolveGlobalUndoTargetAction(makeEl("INPUT", { type: "search" }))
    ).toBe("block");
    expect(resolveGlobalUndoTargetAction(makeEl("TEXTAREA"))).toBe("block");
    expect(
      resolveGlobalUndoTargetAction(
        makeEl("DIV", { isContentEditable: true })
      )
    ).toBe("block");
  });

  it("short-circuits updateFlattenedDictEntryKey when key value is unchanged so blur never pushes no-op Undo", () => {
    const idx = buildGdProjectIndex([
      {
        resPath: "res://scripts/dict_holder.gd",
        uid: "uid://dh",
        content: `
class_name DictHolder
extends Resource

@export var counts: Dictionary[int, int] = {}
`,
      },
    ]);
    const field = idx.classes["DictHolder"].allFields.find(
      (f) => f.name === "counts"
    )!;
    const doc: TresDocument = {
      header: {
        type: "Resource",
        scriptClass: "DictHolder",
        format: 3,
        rawHeaderLine:
          '[gd_resource type="Resource" script_class="DictHolder" format=3]',
      },
      extResources: [],
      subResources: [],
      resource: {
        properties: [
          {
            key: "counts",
            value: {
              kind: "typed_dict",
              keyType: "int",
              valueType: "int",
              entries: [
                {
                  key: { kind: "int", value: 0 },
                  value: { kind: "int", value: 5 },
                },
              ],
            },
          },
        ],
      },
    };

    expect(
      updateFlattenedDictEntryKey(doc, field, 0, { kind: "int", value: 0 }, idx)
    ).toBe(false);
    expect(
      updateFlattenedDictEntryKey(doc, field, 0, { kind: "int", value: 2 }, idx)
    ).toBe(true);
  });
});

describe("Flattened field persistence & robust schema-change filtering", () => {
  const index = buildGdProjectIndex([
    {
      resPath: "res://scripts/stats_block.gd",
      uid: "uid://stats",
      content: `
class_name StatsBlock
extends Resource

@export var hp: int = 100
@export var atk: int = 10
@export var def: int = 5
`,
    },
    {
      resPath: "res://scripts/pair_struct.gd",
      uid: "uid://pair",
      content: `
class_name PairStruct
extends Resource

@export var a: int = 1
@export var b: int = 2
`,
    },
    {
      resPath: "res://scripts/empty_res.gd",
      uid: "uid://empty",
      content: `
class_name EmptyRes
extends Resource
`,
    },
    {
      resPath: "res://scripts/hero_data.gd",
      uid: "uid://hero",
      content: `
class_name HeroData
extends Resource

@export var title: String = ""
@export var stats: StatsBlock
@export var pair: PairStruct
@export var empty_sub: EmptyRes
@export var tags: Array[String] = []
@export var nested_subs: Array[StatsBlock] = []
@export var bonuses: Dictionary[String, int] = {}
@export var raw_dict: Dictionary = {}
`,
    },
  ]);

  const heroFields = index.classes["HeroData"].allFields;
  const fieldByName = (name: string) =>
    heroFields.find((f) => f.name === name)!;

  it("identifies flattenable SubResource, Array[T], and Dictionary[K, V] fields while excluding ineligible types", () => {
    expect(isFieldFlattenable(fieldByName("stats"), index)).toBe(true);
    expect(isFieldFlattenable(fieldByName("tags"), index)).toBe(true);
    expect(isFieldFlattenable(fieldByName("bonuses"), index)).toBe(true);

    // Non-flattenable fields: scalar, 2-field inline struct, empty SubResource, Array[SubResource], untyped Dictionary
    expect(isFieldFlattenable(fieldByName("title"), index)).toBe(false);
    expect(isFieldFlattenable(fieldByName("pair"), index)).toBe(false);
    expect(isFieldFlattenable(fieldByName("empty_sub"), index)).toBe(false);
    expect(isFieldFlattenable(fieldByName("nested_subs"), index)).toBe(false);
    expect(isFieldFlattenable(fieldByName("raw_dict"), index)).toBe(false);
  });

  it("filters persisted flattened fields cleanly when .gd fields are deleted or change to non-flattenable types", () => {
    const saved = {
      stats: true,
      tags: true,
      bonuses: true,
      deleted_field: true,
      title: true, // e.g. previously a SubResource, now changed to String
      pair: true, // e.g. shrunk to 2-field inline struct
      raw_dict: true, // e.g. changed to untyped Dictionary
      stats_disabled: false,
    };

    expect(filterValidFlattenedFields(saved, heroFields, index)).toEqual({
      stats: true,
      tags: true,
      bonuses: true,
    });
    expect(filterValidFlattenedFields(undefined, heroFields, index)).toEqual({});
  });

  it("sanitizes persisted JSON payloads and toggles/cleans per-sheet flattened states without leaving empty shells", () => {
    const dirtyJson = {
      sheet_a: { stats: true, tags: false, bad: "yes", "": true },
      sheet_empty: { a: false },
      sheet_invalid: ["stats"],
      "": { stats: true },
    };
    const sanitized = sanitizeFlattenedFieldsBySheet(dirtyJson);
    expect(sanitized).toEqual({
      sheet_a: { stats: true },
    });

    const added = setSheetFlattenedField(sanitized, "sheet_a", "bonuses", true);
    expect(added).toEqual({
      sheet_a: { stats: true, bonuses: true },
    });
    // No-op when already enabled returns same reference
    expect(setSheetFlattenedField(added, "sheet_a", "bonuses", true)).toBe(added);

    const collapsedOne = setSheetFlattenedField(
      added,
      "sheet_a",
      "stats",
      false
    );
    expect(collapsedOne).toEqual({
      sheet_a: { bonuses: true },
    });

    const collapsedAll = setSheetFlattenedField(
      collapsedOne,
      "sheet_a",
      "bonuses",
      false
    );
    expect(collapsedAll).toEqual({});

    const withTwoSheets = setSheetFlattenedField(
      added,
      "sheet_b",
      "tags",
      true
    );
    expect(removeSheetFlattenedFields(withTwoSheets, "sheet_a")).toEqual({
      sheet_b: { tags: true },
    });
  });
});

function collectHookRuleViolations(filePath: string): string[] {
  const sourceText = fs.readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const violations: string[] = [];

  const isHookCallName = (name: string) => /^use[A-Z0-9_]/.test(name);

  const getCalleeName = (expr: ts.Expression): string | null => {
    if (ts.isIdentifier(expr)) return expr.text;
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
    return null;
  };

  const inspectBlock = (
    block: ts.Block,
    ownerName: string,
    isConditionalContext: boolean
  ) => {
    let seenReturn = false;

    const visitExpr = (node: ts.Node, conditional: boolean) => {
      // Do not descend into nested function declarations/arrows (they have their own hook scope)
      if (
        ts.isFunctionLike(node) &&
        node !== block.parent
      ) {
        return;
      }
      if (ts.isCallExpression(node)) {
        const name = getCalleeName(node.expression);
        if (name && isHookCallName(name)) {
          if (conditional || seenReturn) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            violations.push(
              `${path.basename(filePath)}:${line + 1} (${ownerName}): ${name} called ${
                seenReturn ? "after early return" : "conditionally"
              }`
            );
          }
        }
      }
      if (ts.isConditionalExpression(node)) {
        visitExpr(node.condition, conditional);
        visitExpr(node.whenTrue, true);
        visitExpr(node.whenFalse, true);
        return;
      }
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      ) {
        visitExpr(node.left, conditional);
        visitExpr(node.right, true);
        return;
      }
      ts.forEachChild(node, (child) => visitExpr(child, conditional));
    };

    for (const stmt of block.statements) {
      if (ts.isReturnStatement(stmt)) {
        if (stmt.expression) {
          visitExpr(stmt.expression, isConditionalContext);
        }
        seenReturn = true;
        continue;
      }
      if (
        ts.isIfStatement(stmt) ||
        ts.isSwitchStatement(stmt) ||
        ts.isForStatement(stmt) ||
        ts.isForOfStatement(stmt) ||
        ts.isForInStatement(stmt) ||
        ts.isWhileStatement(stmt) ||
        ts.isDoStatement(stmt)
      ) {
        visitExpr(stmt, true);
        continue;
      }
      if (ts.isTryStatement(stmt)) {
        inspectBlock(stmt.tryBlock, ownerName, isConditionalContext || seenReturn);
        if (stmt.catchClause) {
          inspectBlock(stmt.catchClause.block, ownerName, true);
        }
        if (stmt.finallyBlock) {
          inspectBlock(stmt.finallyBlock, ownerName, isConditionalContext || seenReturn);
        }
        continue;
      }
      visitExpr(stmt, isConditionalContext || seenReturn);
    }
  };

  const walk = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      /^(?:[A-Z]|use[A-Z])/.test(node.name.text) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) ||
        ts.isFunctionExpression(node.initializer)) &&
      ts.isBlock(node.initializer.body)
    ) {
      inspectBlock(node.initializer.body, node.name.text, false);
    } else if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      /^(?:[A-Z]|use[A-Z])/.test(node.name.text) &&
      node.body
    ) {
      inspectBlock(node.body, node.name.text, false);
    }
    ts.forEachChild(node, walk);
  };

  walk(sf);
  return violations;
}

describe("Task 1 regression: Rules of Hooks & SubResource creation resilience", () => {
  it("contains zero conditional or post-early-return React hook calls in SubResourceDrawer and all components", () => {
    const componentsDir = path.resolve(process.cwd(), "src/components");
    const files = fs
      .readdirSync(componentsDir)
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => path.join(componentsDir, f));

    expect(files.some((f) => f.endsWith("SubResourceDrawer.tsx"))).toBe(true);
    const allViolations = files.flatMap((f) => collectHookRuleViolations(f));
    expect(allViolations).toEqual([]);
  });

  it("safely resolves and summarizes newly created, unknown, and script-less SubResources without throwing", () => {
    const index = buildGdProjectIndex(
      [
        {
          resPath: "res://scripts/effect.gd",
          uid: "uid://eff_base",
          content: `
class_name EffectData
extends Resource
@export var power: int = 10
`,
        },
        {
          resPath: "res://scripts/fire_effect.gd",
          uid: "uid://eff_fire",
          content: `
class_name FireEffectData
extends EffectData
@export var burn_ticks: int = 3
`,
        },
      ],
      {
        "res://scripts/effect.gd": "uid://eff_base",
        "res://scripts/fire_effect.gd": "uid://eff_fire",
      },
      ["res://scripts/effect.gd", "res://scripts/fire_effect.gd"],
      {}
    );

    const doc: TresDocument = {
      header: { type: "Resource", format: 3, attrs: {} },
      extResources: [],
      subResources: [],
      resource: { properties: [] },
      rawTrailing: "",
    };

    const created = createSubResourceForClass(doc, "FireEffectData", index);
    expect(resolveSubResourceClass(doc, created, index)?.className).toBe(
      "FireEffectData"
    );
    expect(summarizeSubResource(doc, created, index).className).toBe(
      "FireEffectData"
    );

    // Unknown class / missing script fallback must not throw
    const unknownSub = createSubResourceForClass(doc, "NonExistentEffect", index);
    expect(resolveSubResourceClass(doc, unknownSub, index)).toBeUndefined();
    expect(() => summarizeSubResource(doc, unknownSub, index)).not.toThrow();
  });
});

describe("Task 2: Drawer external .tres jump-to-sheet resolution", () => {
  const index = buildGdProjectIndex(
    [
      {
        resPath: "res://scripts/item.gd",
        content: `
class_name ItemData
extends Resource
@export var title: String = ""
`,
      },
      {
        resPath: "res://scripts/weapon.gd",
        content: `
class_name WeaponData
extends ItemData
@export var damage: int = 5
`,
      },
      {
        resPath: "res://scripts/other.gd",
        content: `
class_name OtherData
extends Resource
`,
      },
    ],
    {},
    [
      "res://data/items/potion.tres",
      "res://data/items/weapons/sword.tres",
      "res://data/unmapped/misc.tres",
      "res://icons/sword.png",
      "res://scenes/hero.tscn",
    ],
    {
      "res://data/items/potion.tres": "ItemData",
      "res://data/items/weapons/sword.tres": "WeaponData",
      "res://data/unmapped/misc.tres": "OtherData",
    }
  );

  const sheets: SheetConfig[] = [
    {
      id: "sheet_items",
      name: "Items",
      className: "ItemData",
      dirRelPath: "data/items",
    },
    {
      id: "sheet_weapons",
      name: "Weapons",
      className: "ItemData",
      dirRelPath: "data/items/weapons",
    },
  ];

  const dummyDoc: TresDocument = {
    header: { type: "Resource", scriptClass: "ItemData", format: 3, attrs: {} },
    extResources: [],
    subResources: [],
    resource: { properties: [] },
    rawTrailing: "",
  };

  const rowsBySheet: Record<string, LoadedTresRow[]> = {
    sheet_items: [
      {
        resPath: "res://data/items/potion.tres",
        absPath: "/proj/data/items/potion.tres",
        relToDir: "potion.tres",
        fileName: "potion.tres",
        originalContent: "",
        baselineDoc: dummyDoc,
        doc: dummyDoc,
        mtimeMs: 100,
        dirtyFields: [],
        isDirty: false,
      },
    ],
  };

  it("identifies only .tres paths as jumpable", () => {
    expect(isTresResourcePath("res://data/items/potion.tres")).toBe(true);
    expect(isTresResourcePath("res://data/items/POTION.TRES")).toBe(true);
    expect(isTresResourcePath("res://icons/sword.png")).toBe(false);
    expect(isTresResourcePath("res://scenes/hero.tscn")).toBe(false);
    expect(isTresResourcePath("")).toBe(false);
    expect(isTresResourcePath(null)).toBe(false);
  });

  it("resolves loaded rows, specific directory + subclass fallback, unmapped .tres, and non-.tres", () => {
    // 1. Authoritative loaded row hit
    expect(
      resolveJumpableTresSheet(
        "res://data/items/potion.tres",
        sheets,
        rowsBySheet,
        index
      )?.id
    ).toBe("sheet_items");

    // 2. Unloaded .tres matched via most-specific directory + class inheritance (WeaponData extends ItemData)
    expect(
      resolveJumpableTresSheet(
        "res://data/items/weapons/sword.tres",
        sheets,
        rowsBySheet,
        index
      )?.id
    ).toBe("sheet_weapons");

    // 3. Unmapped .tres returns null
    expect(
      resolveJumpableTresSheet(
        "res://data/unmapped/misc.tres",
        sheets,
        rowsBySheet,
        index
      )
    ).toBeNull();

    // 4. Non-.tres files always return null
    expect(
      resolveJumpableTresSheet("res://icons/sword.png", sheets, rowsBySheet, index)
    ).toBeNull();
    expect(
      resolveJumpableTresSheet("res://scenes/hero.tscn", sheets, rowsBySheet, index)
    ).toBeNull();
    expect(
      resolveJumpableTresSheet("", sheets, rowsBySheet, index)
    ).toBeNull();
  });
});
