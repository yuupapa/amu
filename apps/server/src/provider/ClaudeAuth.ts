import type { ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import type { PtyAdapter } from "@t3tools/shared/PtyAdapter";
import { makeCliTerminalAuth } from "./CliTerminalAuth.ts";

interface CliAuthOptions {
  readonly instanceId: ProviderInstanceId;
  readonly enabled: boolean;
  readonly binaryPath: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly credentialKey: string;
  readonly pty: PtyAdapter["Service"];
  readonly refresh: Effect.Effect<boolean, ProviderSetupError>;
}

/** Runs the official CLI in the same account environment as the Claude driver. */
export const makeClaudeAuth = (options: CliAuthOptions) =>
  makeCliTerminalAuth({
    ...options,
    providerName: "Claude",
    defaultBinary: "claude",
    methodName: "Sign in with Claude",
    loginArgs: ["auth", "login", "--claudeai"],
    logoutArgs: ["auth", "logout"],
  });

/** Runs `codex login` with the instance's CODEX_HOME, so the login lands in its account. */
export const makeCodexCliAuth = (options: CliAuthOptions) =>
  makeCliTerminalAuth({
    ...options,
    providerName: "Codex",
    defaultBinary: "codex",
    methodName: "Sign in with ChatGPT",
    loginArgs: ["login"],
    logoutArgs: ["logout"],
  });
