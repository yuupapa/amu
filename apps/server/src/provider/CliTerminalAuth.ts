import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Queue from "effect/Queue";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import type { PtyAdapter } from "@t3tools/shared/PtyAdapter";

/**
 * Sign-in through a provider's official CLI, run in a terminal shown on the
 * provider card. Shared by every CLI provider whose login is an interactive
 * command, so they all get the same "Sign in" button.
 */
export const makeCliTerminalAuth = Effect.fn("makeCliTerminalAuth")(function* (options: {
  readonly providerName: string;
  readonly defaultBinary: string;
  readonly methodName: string;
  readonly loginArgs: ReadonlyArray<string>;
  readonly logoutArgs: ReadonlyArray<string>;
  readonly instanceId: ProviderInstanceId;
  readonly enabled: boolean;
  readonly binaryPath: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly credentialKey: string;
  readonly pty: PtyAdapter["Service"];
  readonly refresh: Effect.Effect<boolean, ProviderSetupError>;
}) {
  const failure = (operation: string, detail: string) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation, detail });
  const run = (args: ReadonlyArray<string>, context?: ProviderAuthFlow.ProviderAuthFlowContext) =>
    Effect.gen(function* () {
      if (!options.enabled)
        return yield* failure("start", `Enable ${options.providerName} before signing in.`);
      const exited = yield* Deferred.make<number>();
      const output = yield* Queue.sliding<string>(64);
      const process = yield* options.pty
        .spawn({
          shell: options.binaryPath || options.defaultBinary,
          args: [...args],
          cwd: options.cwd,
          cols: 80,
          rows: 24,
          env: options.environment,
        })
        .pipe(
          Effect.mapError(() =>
            failure("start", `Could not open the ${options.providerName} sign-in terminal.`),
          ),
        );
      const detachData = process.onData((data) => {
        Queue.offerUnsafe(output, data.slice(-16_384));
      });
      const detachExit = process.onExit(({ exitCode }) => {
        Deferred.doneUnsafe(exited, Effect.succeed(exitCode));
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          detachData();
          detachExit();
          try {
            process.kill();
          } catch {
            /* Already exited. */
          }
        }),
      );
      if (context) {
        let transcript = "";
        let outputOffset = 0;
        const update = () =>
          context.setInteraction(
            { type: "terminal", id: "terminal", output: transcript, outputOffset },
            (response) =>
              response.type === "terminal"
                ? Effect.try({
                    try: () => {
                      if (response.size) process.resize(response.size.cols, response.size.rows);
                      if (response.data) process.write(response.data);
                    },
                    catch: () =>
                      failure(
                        "respond",
                        `The ${options.providerName} sign-in terminal is no longer available.`,
                      ),
                  })
                : Effect.void,
          );
        yield* update();
        yield* Queue.take(output).pipe(
          Effect.flatMap((data) => {
            outputOffset += data.length;
            transcript = (transcript + data).slice(-16_384);
            return update();
          }),
          Effect.forever,
          Effect.forkScoped,
        );
      }
      if ((yield* Deferred.await(exited)) !== 0)
        return yield* failure(
          "start",
          `The ${options.providerName} authentication command did not finish successfully.`,
        );
    }).pipe(Effect.scoped);
  return yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: options.credentialKey },
    methods: Effect.succeed([
      {
        id: "subscription",
        name: options.methodName,
        description: null,
        type: "terminal" as const,
      },
    ]),
    defaultMethodId: "subscription",
    authenticate: (_, context) =>
      Effect.gen(function* () {
        yield* run(options.loginArgs, context);
        yield* context.verifying;
        if (!(yield* options.refresh))
          return yield* failure(
            "start",
            `${options.providerName} sign-in could not be verified. Try signing in again.`,
          );
      }),
    logout: Effect.gen(function* () {
      yield* run(options.logoutArgs).pipe(
        Effect.timeoutOrElse({
          duration: 30_000,
          orElse: () =>
            Effect.fail(failure("logout", `${options.providerName} sign-out timed out.`)),
        }),
      );
      if (yield* options.refresh)
        return yield* failure(
          "logout",
          `${options.providerName} is still authenticated. Check this provider's credentials.`,
        );
    }),
  });
});
