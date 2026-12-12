import { createContext, use } from "react";

/**
 * Names the region a popup belongs to. Popups portal out of their region's DOM, so the
 * region provides `PopupOwnerContext` and every portalled popup root spreads
 * `usePopupOwnerProps()`; `popupOwnerOf` then reads the same owner from the region and
 * from its popups.
 */
export const POPUP_OWNER_ATTRIBUTE = "data-popup-owner";

export const PopupOwnerContext = createContext<string | null>(null);

/** The owner attribute for a portalled popup root, or nothing outside an owned region. */
export function usePopupOwnerProps(): { readonly "data-popup-owner"?: string } {
  const owner = use(PopupOwnerContext);
  return owner === null ? {} : { [POPUP_OWNER_ATTRIBUTE]: owner };
}

/** The owner of the region or popup `target` is in, or null outside every owned region. */
export function popupOwnerOf(target: EventTarget | null | undefined): string | null {
  if (typeof Element === "undefined" || !(target instanceof Element)) return null;
  return target.closest(`[${POPUP_OWNER_ATTRIBUTE}]`)?.getAttribute(POPUP_OWNER_ATTRIBUTE) ?? null;
}
