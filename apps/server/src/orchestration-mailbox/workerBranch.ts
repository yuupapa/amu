export const WORKER_BRANCH_PREFIX = "amu-worker/";

/**
 * The branch a worker_start request gets. Derived from the request's stable
 * command id, so a retried request finds the worktree its first attempt made
 * instead of creating a second one.
 */
export function workerBranchName(commandId: string): string {
  return `${WORKER_BRANCH_PREFIX}${stableHash(commandId).slice(0, 12)}`;
}

/** FNV-1a 64-bit as 16 hex digits: stable across runs and platforms; uniqueness, not secrecy. */
export function stableHash(value: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(value)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}
