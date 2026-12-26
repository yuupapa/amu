import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentServerConfigsAtom } from "@t3tools/client-runtime/state/shell";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime, mobileServerConfigSubscription } from "../connection/runtime";
import { findPublishedMobileTheme } from "../lib/mobileTheme";
import { environmentSession } from "./session";
import { createThreadListEnvironmentsAtom } from "./thread-list-environments";

export const serverEnvironment = createServerEnvironmentAtoms(connectionAtomRuntime, {
  initialConfigValueAtom: environmentSession.initialConfigValueAtom,
  ...mobileServerConfigSubscription,
});
export const environmentServerConfigsAtom = createEnvironmentServerConfigsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

// Keep unrelated server-config changes out of the root appearance provider.
export const selectedPublishedThemeAtom = Atom.family((key: string | null) =>
  Atom.make((get) =>
    key === null ? null : findPublishedMobileTheme(get(environmentServerConfigsAtom), key),
  ),
);

export const threadListEnvironmentsAtom = createThreadListEnvironmentsAtom(
  environmentServerConfigsAtom,
);
