import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export type MemoryPressureLevel = "normal" | "warning" | "critical" | "unknown";

/** The operating system's own verdict. `unknown` where it has none or the read fails. */
export class MemoryPressure extends Context.Service<
  MemoryPressure,
  { readonly read: Effect.Effect<MemoryPressureLevel> }
>()("t3/resourceTelemetry/MemoryPressure") {}

/** Reads `kern.memorystatus_vm_pressure_level`, which is 1, 2 or 4. */
export function parseDarwinPressure(output: string): MemoryPressureLevel {
  switch (output.trim()) {
    case "1":
      return "normal";
    case "2":
      return "warning";
    case "4":
      return "critical";
    default:
      return "unknown";
  }
}

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin") return MemoryPressure.of({ read: Effect.succeed("unknown") });
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "host") =>
      spawner
        .string(
          ChildProcess.make("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], {
            stdin: "ignore",
            stderr: "ignore",
          }),
        )
        .pipe(
          Effect.timeout("1 second"),
          Effect.orElseSucceed(() => ""),
          Effect.map(parseDarwinPressure),
        ),
    timeToLive: "5 seconds",
  });
  return MemoryPressure.of({ read: Cache.get(cache, "host") });
});

export const layer = Layer.effect(MemoryPressure, make);
