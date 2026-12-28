import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import { PhoneError, type PhoneThreads, type PhoneVideo } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

export function videoPaths(text: string) {
  const links: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    for (const match of line.matchAll(
      /\]\(\s*<?([^<>\n]{1,4096}?\.(?:mp4|mov|webm|m4v))>?(?:\s+"[^"]*")?\s*\)/gi,
    )) {
      try {
        const path = decodeURIComponent(
          match[1]!.replace(/^file:\/\/\//i, "/").replaceAll(/\\([()])/g, "$1"),
        );
        if (!/^(?:[a-z][a-z\d+.-]+:|[/\\]{2})/i.test(path) && !/[\0\r\n]/.test(path))
          links.push(path);
      } catch {
        continue;
      }
    }
  }
  return links;
}

export const makeVideos = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const paths = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  return Effect.fn("Phone.videos")(
    function* ({ threads }: PhoneThreads) {
      const since = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 14 }));
      const videos: PhoneVideo[] = [];
      for (const { threadId } of threads) {
        const rows = yield* sql<{
          created_at: string;
          text: string;
        }>`SELECT created_at,json_extract(payload_json,'$.text') AS text FROM (SELECT created_at,role,streaming,payload_json FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} AND created_at>=${since} ORDER BY created_at DESC,message_id DESC LIMIT 256) WHERE role='assistant' AND streaming=0`;
        const seen = new Set<string>();
        let root: string | undefined;
        for (const row of rows) {
          if (seen.size >= 32) break;
          for (const raw of videoPaths(row.text ?? "")) {
            const expanded = expandHomePath(raw, home);
            if (!paths.isAbsolute(expanded) && root === undefined) {
              const [context] = yield* sql<{
                root: string;
              }>`SELECT coalesce(json_extract(t.payload_json,'$.worktreePath'),p.workspace_root) AS root FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id=t.project_id WHERE t.thread_id=${threadId} LIMIT 1`;
              root = context?.root ?? "";
            }
            if (!paths.isAbsolute(expanded) && !root) continue;
            const path = paths.resolve(root || "/", expanded);
            if (seen.has(path)) continue;
            seen.add(path);
            // Effect FileSystem.Info drops ctime and sub-ms precision. Keep the full stat
            // without reading every video into memory on every refresh.
            const info = yield* Effect.tryPromise(() => NodeFSP.stat(path, { bigint: true })).pipe(
              Effect.orElseSucceed(() => null),
            );
            if (info?.isFile())
              videos.push({
                threadId,
                revision: NodeCrypto.createHash("sha256")
                  .update(
                    JSON.stringify([
                      threadId,
                      path,
                      ...[info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String),
                    ]),
                  )
                  .digest("hex"),
                path,
                name: paths.basename(path),
                bytes: Number(info.size),
                at: row.created_at,
              });
            if (seen.size >= 32) break;
          }
        }
      }
      return videos;
    },
    Effect.mapError(() => new PhoneError()),
  );
});
