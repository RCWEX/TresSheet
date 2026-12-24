import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { filterProjectFiles } from "../src/components/ExtResourcePicker";

const TEST_INDEX = buildGdProjectIndex(
  [
    {
      resPath: "res://scripts/audio_cue.gd",
      uid: "uid://audiocue",
      content: `class_name AudioCue
extends Resource

@export var volume_db: float = 0.0
`,
    },
    {
      resPath: "res://scripts/building_data.gd",
      uid: "uid://bldg",
      content: `class_name BuildingData
extends Resource

@export var display_name: String = ""
`,
    },
    {
      resPath: "res://scripts/effect_base.gd",
      uid: "uid://effbase",
      content: `@abstract
class_name EffectBase
extends Resource

@export var power: int = 1
`,
    },
    {
      resPath: "res://scripts/burn_effect.gd",
      uid: "uid://burneff",
      content: `class_name BurnEffect
extends EffectBase

@export var ticks: int = 3
`,
    },
  ],
  {},
  [
    "res://data/buildings/barracks.tres",
    "res://data/effects/burn_dot.tres",
    "res://ui/main_theme.tres",
    "res://art/icon.png",
    "res://art/atlas_icon.tres",
    "res://art/grad_tex.tres",
    "res://audio/hit.wav",
    "res://audio/bgm.ogg",
    "res://audio/footstep_random.tres",
    "res://shaders/glow.gdshader",
    "res://shaders/dissolve_visual.tres",
    "res://fonts/ui.ttf",
    "res://fonts/bold_var.tres",
    "res://scenes/hero.tscn",
    "res://scripts/audio_cue.gd",
  ],
  {
    "res://data/buildings/barracks.tres": "BuildingData",
    "res://data/effects/burn_dot.tres": "BurnEffect",
  },
  {
    "res://data/buildings/barracks.tres": "Resource",
    "res://data/effects/burn_dot.tres": "Resource",
    "res://ui/main_theme.tres": "Theme",
    "res://art/atlas_icon.tres": "AtlasTexture",
    "res://art/grad_tex.tres": "GradientTexture2D",
    "res://audio/footstep_random.tres": "AudioStreamRandomizer",
    "res://shaders/dissolve_visual.tres": "VisualShader",
    "res://fonts/bold_var.tres": "FontVariation",
  }
);

describe("ExtResourcePicker strict filterProjectFiles", () => {
  it("returns empty list when no .tres matches a custom Resource class (never falls back to unrelated .tres)", () => {
    expect(filterProjectFiles(TEST_INDEX, "AudioCue")).toEqual([]);
  });

  it("matches target custom class and its subclasses strictly", () => {
    expect(filterProjectFiles(TEST_INDEX, "BuildingData")).toEqual([
      "res://data/buildings/barracks.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "EffectBase")).toEqual([
      "res://data/effects/burn_dot.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "BurnEffect")).toEqual([
      "res://data/effects/burn_dot.tres",
    ]);
  });

  it("lists all .tres files only for generic Resource or unspecified resourceType", () => {
    const allTres = TEST_INDEX.projectFiles.filter((f) => f.endsWith(".tres"));
    expect(filterProjectFiles(TEST_INDEX, "Resource")).toEqual(allTres);
    expect(filterProjectFiles(TEST_INDEX, undefined)).toEqual(allTres);
  });

  it("includes compatible built-in .tres resources for Texture2D, AudioStream*, Shader, Font, and Theme while excluding unrelated .tres", () => {
    expect(filterProjectFiles(TEST_INDEX, "Texture2D")).toEqual([
      "res://art/icon.png",
      "res://art/atlas_icon.tres",
      "res://art/grad_tex.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "AtlasTexture")).toEqual([
      "res://art/atlas_icon.tres",
    ]);

    expect(filterProjectFiles(TEST_INDEX, "AudioStream")).toEqual([
      "res://audio/hit.wav",
      "res://audio/bgm.ogg",
      "res://audio/footstep_random.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "AudioStreamRandomizer")).toEqual([
      "res://audio/footstep_random.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "AudioStreamWAV")).toEqual([
      "res://audio/hit.wav",
    ]);

    expect(filterProjectFiles(TEST_INDEX, "Shader")).toEqual([
      "res://shaders/glow.gdshader",
      "res://shaders/dissolve_visual.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "Font")).toEqual([
      "res://fonts/ui.ttf",
      "res://fonts/bold_var.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "Theme")).toEqual([
      "res://ui/main_theme.tres",
    ]);
    expect(filterProjectFiles(TEST_INDEX, "TileSet")).toEqual([]);
    expect(filterProjectFiles(TEST_INDEX, "PackedScene")).toEqual([
      "res://scenes/hero.tscn",
    ]);
  });

  it("honors explicit @export_file filters", () => {
    expect(filterProjectFiles(TEST_INDEX, undefined, ["*.wav", "*.ogg"])).toEqual([
      "res://audio/hit.wav",
      "res://audio/bgm.ogg",
    ]);
  });
});
