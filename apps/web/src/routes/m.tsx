import { createFileRoute, redirect } from "@tanstack/react-router";
import { PhonePage } from "../amu/phone/PhonePage";
export const Route = createFileRoute("/m")({
  beforeLoad: ({ context }) => {
    if (context.authGateState.status !== "authenticated")
      throw redirect({ to: "/pair", search: { returnTo: "/m" }, replace: true });
  },
  component: PhonePage,
});
