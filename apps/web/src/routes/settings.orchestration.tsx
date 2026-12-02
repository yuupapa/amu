import { createFileRoute } from "@tanstack/react-router";
import { OrchestrationSettingsPanel } from "../components/settings/OrchestrationSettings";

export const Route = createFileRoute("/settings/orchestration")({
  component: OrchestrationSettingsPanel,
});
