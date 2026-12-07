import { describe, expect, it } from "vite-plus/test";

import { getCssZoom, unzoomedBoundingClientRect } from "./cssZoom";

describe("cssZoom", () => {
  it("returns 1 when currentCSSZoom is missing or invalid", () => {
    expect(getCssZoom(null)).toBe(1);
    expect(getCssZoom({} as Element)).toBe(1);
    expect(getCssZoom({ currentCSSZoom: 0 } as unknown as Element)).toBe(1);
    expect(getCssZoom({ currentCSSZoom: Number.NaN } as unknown as Element)).toBe(1);
  });

  it("divides bounding rect dimensions and coordinates by currentCSSZoom", () => {
    const fakeElement = {
      currentCSSZoom: 0.75,
      getBoundingClientRect: () => ({
        left: 75,
        top: 150,
        right: 375,
        bottom: 225,
        width: 300,
        height: 75,
        x: 75,
        y: 150,
      }),
    } as unknown as Element;

    expect(unzoomedBoundingClientRect(fakeElement)).toEqual({
      left: 100,
      top: 200,
      right: 500,
      bottom: 300,
      width: 400,
      height: 100,
      x: 100,
      y: 200,
    });
  });

  it("returns the original rect unchanged when zoom is 1", () => {
    const rect = {
      left: 10,
      top: 20,
      right: 110,
      bottom: 70,
      width: 100,
      height: 50,
      x: 10,
      y: 20,
    };
    const fakeElement = {
      currentCSSZoom: 1,
      getBoundingClientRect: () => rect,
    } as unknown as Element;

    expect(unzoomedBoundingClientRect(fakeElement)).toBe(rect);
  });
});
