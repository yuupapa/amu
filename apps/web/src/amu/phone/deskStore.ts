import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";
import type { Filter } from "./work";

// Keep only presentation state. Never carry a question or a draft between environments.
type Desk = {
  dock: EnvironmentId | null;
  home: EnvironmentId | null;
  filter: Filter;
  // Each sidebar click targets the whole list, even on a repeated selection.
  sidebarSelection?: { id: EnvironmentId };
  list?: { id: EnvironmentId; open: () => void } | null;
  counts: { id: EnvironmentId; waiting: number; stopped: number } | null;
};
export const useDesk = create<Desk>(() => ({
  dock: null,
  home: null,
  filter: "全案件",
  counts: null,
}));
export function showDesk(id: EnvironmentId, filter: Filter = "全案件") {
  useDesk.setState({ dock: id, filter, sidebarSelection: { id } });
}
export function hideDesk() {
  useDesk.setState({ dock: null, filter: "全案件" });
}

// Keep this breakpoint aligned with the compact home layout in phone.module.css.
export function chooseDeskFilter(id: EnvironmentId, filter: Filter) {
  const list = useDesk.getState().list;
  if (list?.id === id) {
    useDesk.setState({ filter, sidebarSelection: { id } });
    if (window.innerWidth <= 1050) list.open();
    return;
  }
  showDesk(id, filter);
}
