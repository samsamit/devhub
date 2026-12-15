import { describe, expect, it } from "vite-plus/test";
import { contrast, formatColour, over, parseColour } from "./colour.ts";

const css = (value: string) => {
  const parsed = parseColour(value);
  return parsed ? formatColour(parsed) : null;
};

describe("parseColour and formatColour", () => {
  it("keeps theme.css's oklch values exactly", () => {
    for (const value of [
      "oklch(1 0 0)",
      "oklch(0.145 0 0)",
      "oklch(0.577 0.245 27.325)",
      "oklch(0.488 0.243 264.376)",
      "oklch(1 0 0 / 10%)",
      "oklch(1 0 0 / 15%)",
    ]) {
      expect(css(value)).toBe(value);
    }
  });

  it("reads oklch with percentages, deg, none and a decimal alpha", () => {
    expect(css("oklch(50% 0.1 120deg)")).toBe("oklch(0.5 0.1 120)");
    expect(css("oklch(0.5 50% 120)")).toBe("oklch(0.5 0.2 120)");
    expect(css("oklch(0.5 0 none)")).toBe("oklch(0.5 0 0)");
    expect(css("oklch(0.5 0.1 480)")).toBe("oklch(0.5 0.1 120)");
    expect(css("OKLCH( 0.5  0.1  120 / 0.5 )")).toBe("oklch(0.5 0.1 120 / 50%)");
  });

  it("turns hex, rgb, hsl and oklab into oklch", () => {
    expect(css("#fff")).toBe("oklch(1 0 0)");
    expect(css("#000000")).toBe("oklch(0 0 0)");
    expect(css("#FFFFFF80")).toBe("oklch(1 0 0 / 50.196%)");
    expect(css("#f00")).toBe(css("rgb(255 0 0)"));
    expect(css("rgb(255, 0, 0)")).toBe(css("rgba(255,0,0,1)"));
    expect(css("rgb(100% 0% 0%)")).toBe(css("#ff0000"));
    expect(css("hsl(0 100% 50%)")).toBe(css("#ff0000"));
    expect(css("hsla(0, 100%, 50%, 0.5)")).toBe(css("rgb(255 0 0 / 50%)"));
    expect(css("oklab(1 0 0)")).toBe("oklch(1 0 0)");
    expect(css("transparent")).toBe("oklch(0 0 0 / 0%)");
    // Modern hsl takes plain numbers on the percent scale, as browsers do.
    expect(css("hsl(120 50 50)")).toBe(css("hsl(120 50% 50%)"));
    // Pure red, as published for OKLCH.
    expect(css("#ff0000")).toBe("oklch(0.628 0.2577 29.234)");
  });

  it("refuses anything that is not one colour", () => {
    for (const value of [
      "",
      "red",
      "#ff",
      "#gggggg",
      "oklch(2 0 0)",
      "oklch(0.5 -1 0)",
      "oklch(0.5 0.1 0 / 2)",
      "oklch(0.5 0.1)",
      "oklch(0.5 0.1 0); background: url(x)",
      "oklch(0.5 0.1 0)}",
      "rgb(300 0 0)",
      "var(--primary)",
      "url(https://example.com/x.png)",
      "</style>",
      "oklch(0.5 0.1 0) oklch(0.5 0.1 0)",
      // Forms CSS itself refuses.
      "hsl(120, .5, .5)",
      "rgb(1,2,3 / .5)",
      "rgb(1 2, 3)",
      "oklch(0.5, 0.1, 30)",
      "oklch(.5 .1 30%)",
      "oklab(.5 .5 .5)",
    ]) {
      expect(parseColour(value), value).toBeNull();
    }
  });
});

describe("formatColour", () => {
  it("refuses numbers that are not finite, rather than write invalid CSS", () => {
    expect(() => formatColour({ l: Number.NaN, c: 0.1, h: 0, alpha: 1 })).toThrow();
    expect(() => formatColour({ l: 0.5, c: 0.1, h: Infinity, alpha: 1 })).toThrow();
  });
});

describe("contrast", () => {
  it("draws a translucent backdrop over the mode's background", () => {
    const text = parseColour("oklch(0.985 0 0)")!;
    const line = parseColour("oklch(1 0 0 / 10%)")!;
    const dark = parseColour("oklch(0.145 0 0)")!;
    expect(contrast(text, line, dark)).toBeGreaterThan(10);
  });

  it("is 21:1 for black on white and 1:1 for a colour on itself", () => {
    const white = parseColour("#fff")!;
    const black = parseColour("#000")!;
    expect(contrast(black, white)).toBeCloseTo(21, 1);
    expect(contrast(white, white)).toBeCloseTo(1, 5);
  });

  it("matches WCAG's figure for a known grey", () => {
    // #767676 on white is the classic 4.54:1.
    expect(contrast(parseColour("#767676")!, parseColour("#fff")!)).toBeCloseTo(4.54, 1);
  });

  it("composites a translucent colour over its backdrop", () => {
    const white = parseColour("#fff")!;
    const black = parseColour("#000")!;
    const half = over(parseColour("rgb(0 0 0 / 50%)")!, white);
    expect(contrast(half, white)).toBeLessThan(contrast(black, white));
    expect(contrast(half, white)).toBeGreaterThan(1);
  });
});
