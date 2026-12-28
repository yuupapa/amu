import { useParams } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef } from "react";
import { useDesk, hideDesk } from "./deskStore";
const Desk = lazy(async () => ({ default: (await import("./PhonePage")).WorkDesk }));
export function WorkPanel() {
  const { dock, home } = useDesk();
  const route = useParams({ strict: false, select: (params) => params.environmentId });
  const previous = useRef(route);
  useEffect(() => {
    if (previous.current !== route && route && dock && route !== dock) hideDesk();
    previous.current = route;
  }, [route, dock]);
  if (!dock || home) return null;
  return (
    <Suspense fallback={null}>
      <Desk key={dock} environmentId={dock} mode="panel" />
    </Suspense>
  );
}
