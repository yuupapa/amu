import { createContext } from "react";

/**
 * True for a thread shown as a side chat in its parent's panel; its global shortcuts and
 * window listeners stand down so the main chat keeps them.
 */
export const BackgroundThreadContext = createContext(false);
