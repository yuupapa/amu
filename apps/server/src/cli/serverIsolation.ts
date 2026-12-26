// @effect-diagnostics nodeBuiltinImport:off - Startup preflight before creating any server directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// Resolve existing ancestors even on the first start, when userdata does not exist yet.
function canonical(file: string): string {
  if (NodeFS.lstatSync(file, { throwIfNoEntry: false })) return NodeFS.realpathSync.native(file);
  const parent = NodePath.dirname(file);
  if (parent === file) throw new Error("Cannot resolve server storage root");
  return NodePath.join(canonical(parent), NodePath.basename(file));
}

/**
 * Whether this process runs development code, which must not touch live userdata.
 * NODE_ENV=development is ignored: shells export it, and they start installed builds too.
 */
export function requiresIsolatedStorage(
  env: NodeJS.ProcessEnv = process.env,
  moduleUrl = import.meta.url,
): boolean {
  return moduleUrl.endsWith(".ts") || env.NODE_ENV === "test" || Boolean(env.VITE_DEV_SERVER_URL);
}

export function assertIsolatedStorage(
  dbPath: string,
  protectedHomes = [
    NodePath.join(NodeOS.homedir(), ".t3"),
    NodePath.join(NodeOS.homedir(), "Library", "Application Support", "Amu", "runtime"),
    ...(process.env.APPDATA ? [NodePath.join(process.env.APPDATA, "Amu", "runtime")] : []),
  ],
) {
  const state = NodePath.dirname(dbPath);
  const target = canonical(state);
  for (const home of protectedHomes) {
    const live = canonical(NodePath.join(home, "userdata"));
    if (NodePath.relative(live, target) === "") {
      throw new Error(
        "Refusing to open live userdata from development code. Use an isolated --base-dir.",
      );
    }
  }
  for (const db of [dbPath, NodePath.join(state, "state.sqlite")]) {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const entry = NodeFS.lstatSync(db + suffix, { throwIfNoEntry: false });
      if (entry && (!entry.isFile() || entry.nlink !== 1)) {
        throw new Error(
          "Refusing linked or non-regular SQLite storage. Use an isolated --base-dir.",
        );
      }
    }
  }
}
