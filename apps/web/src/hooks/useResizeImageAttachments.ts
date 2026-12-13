import * as Schema from "effect/Schema";
import { getLocalStorageItem, useLocalStorage } from "./useLocalStorage";

const key = "amu:resize-image-attachments";

export function useResizeImageAttachments() {
  return useLocalStorage(key, true, Schema.Boolean);
}

// Read at intake time, including desktop captures outside the composer.
export function resizeImageAttachmentsEnabled() {
  try {
    return getLocalStorageItem(key, Schema.Boolean) ?? true;
  } catch {
    return true;
  }
}
