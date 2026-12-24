import { describe, expect, it } from "vitest";
import {
  computeTooltipPosition,
  fieldTooltipAttrs,
  locTooltipAttrs,
} from "../src/utils/tooltipAttrs";

describe("tooltipAttrs", () => {
  it("builds structured field tooltip attributes with raw name, type, and optional doc", () => {
    const withDoc = fieldTooltipAttrs({
      name: "move_speed",
      rawType: "float",
      docComment: "单位移动速度（像素/秒）",
    });
    expect(withDoc).toEqual({
      "data-tooltip-kind": "field",
      "data-tooltip-name": "move_speed",
      "data-tooltip-type": "float",
      "data-tooltip-doc": "单位移动速度（像素/秒）",
    });

    const withoutDoc = fieldTooltipAttrs({
      name: "display_name",
      rawType: "String",
      docComment: "   ",
    });
    expect(withoutDoc).toEqual({
      "data-tooltip-kind": "field",
      "data-tooltip-name": "display_name",
      "data-tooltip-type": "String",
    });
  });

  it("places tooltip below anchor by default and clamps horizontally inside viewport", () => {
    const nearLeft = computeTooltipPosition(
      { left: 4, top: 40, right: 24, bottom: 64, width: 20, height: 24 },
      140,
      28,
      1280,
      720
    );
    expect(nearLeft.placement).toBe("bottom");
    expect(nearLeft.left).toBe(8);
    expect(nearLeft.top).toBe(70);

    const nearRight = computeTooltipPosition(
      { left: 1240, top: 40, right: 1272, bottom: 64, width: 32, height: 24 },
      160,
      28,
      1280,
      720
    );
    expect(nearRight.placement).toBe("bottom");
    expect(nearRight.left).toBe(1280 - 160 - 8);
  });

  it("flips tooltip above anchor when bottom edge would clip", () => {
    const nearBottom = computeTooltipPosition(
      { left: 400, top: 690, right: 480, bottom: 714, width: 80, height: 24 },
      180,
      40,
      1280,
      720
    );
    expect(nearBottom.placement).toBe("top");
    expect(nearBottom.top).toBe(690 - 40 - 6);
  });

  it("builds truncated multi-locale tooltip attributes for localized cells", () => {
    const longText = `第一行\n${"很长的描述".repeat(30)}`;
    const attrs = locTooltipAttrs(
      {
        key: "UNIT_KNIGHT_DESC",
        csvResPath: "res://localization/units.csv",
        csvLocales: ["zh_CN", "en", "ja"],
        locales: {
          zh_CN: longText,
          en: "Royal Knight",
          ja: "",
        },
      },
      "zh_CN",
      2,
      20
    );
    expect(attrs["data-tooltip-kind"]).toBe("loc");
    const payload = JSON.parse(attrs["data-tooltip-loc"]);
    expect(payload.key).toBe("UNIT_KNIGHT_DESC");
    expect(payload.csvPath).toBe("localization/units.csv");
    expect(payload.activeLocale).toBe("zh_CN");
    expect(payload.totalLocales).toBe(3);
    expect(payload.rows).toHaveLength(2);
    expect(payload.rows[0][0]).toBe("zh_CN");
    expect(payload.rows[0][1]).toContain("↵");
    expect(payload.rows[0][1].length).toBeLessThanOrEqual(20);
    expect(payload.rows[0][1].endsWith("…")).toBe(true);
    expect(payload.rows[1]).toEqual(["en", "Royal Knight"]);
  });
});
