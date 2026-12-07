export interface UnzoomedRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
}

/**
 * Returns the cumulative CSS `zoom` factor affecting `element` (Chrome 128+ /
 * Electron). Falls back to `1` when unzoomed or unsupported.
 */
export function getCssZoom(element: Element | null | undefined): number {
  const zoom = (element as (Element & { currentCSSZoom?: number }) | null | undefined)
    ?.currentCSSZoom;
  return typeof zoom === "number" && Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/**
 * Converts `element.getBoundingClientRect()` from viewport pixels back into
 * the element's unzoomed CSS layout pixel space so measurements match
 * `clientWidth`, `offsetHeight`, `scrollTop`, and `ResizeObserver` `borderBoxSize`.
 */
export function unzoomedBoundingClientRect(element: Element): UnzoomedRect {
  const rect = element.getBoundingClientRect();
  const zoom = getCssZoom(element);
  if (zoom === 1) return rect;
  return {
    left: rect.left / zoom,
    top: rect.top / zoom,
    right: rect.right / zoom,
    bottom: rect.bottom / zoom,
    width: rect.width / zoom,
    height: rect.height / zoom,
    x: rect.x / zoom,
    y: rect.y / zoom,
  };
}
