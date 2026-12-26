import {
  BotError,
  type BotCreateInput,
  type BotUpdateInput,
  type CommandId,
  ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Projects from "../../project/ProjectService.ts";

const databaseError = (cause: unknown) => new BotError({ reason: "database", cause });
const serviceError = (cause: unknown) => new BotError({ reason: "service", cause });
const decode = Schema.decodeUnknownEffect(
  Schema.Struct({
    original_title: Schema.String,
    original_model: Schema.NullOr(Schema.fromJsonString(ModelSelection)),
    applied_title: Schema.String,
    applied_model: Schema.fromJsonString(ModelSelection),
  }),
);

// Only adoption has a previous identity. Keep both the original and the last
// Bot-applied value of each field, so a later project edit takes precedence.
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* Projects.ProjectService;
  yield* sql`CREATE TABLE IF NOT EXISTS amu_bot_project_defaults (
   project_id TEXT PRIMARY KEY, request_id TEXT NOT NULL,
   original_title TEXT NOT NULL, original_model TEXT,
   applied_title TEXT NOT NULL, applied_model TEXT NOT NULL
 )`.pipe(Effect.mapError(databaseError));

  const capture = (
    project: { id: ProjectId; title: string; defaultModelSelection: ModelSelection | null },
    input: BotCreateInput,
  ) =>
    sql`INSERT INTO amu_bot_project_defaults (project_id,request_id,original_title,original_model,applied_title,applied_model)
  VALUES (${project.id},${input.clientRequestId},${project.title},${project.defaultModelSelection === null ? null : JSON.stringify(project.defaultModelSelection)},${input.name},${JSON.stringify(input.modelSelection)})`.pipe(
      Effect.mapError(databaseError),
      Effect.asVoid,
    );
  const track = (input: BotUpdateInput) =>
    sql`UPDATE amu_bot_project_defaults SET applied_title=COALESCE(${input.name ?? null},applied_title),
  applied_model=COALESCE(${input.modelSelection ? JSON.stringify(input.modelSelection) : null},applied_model)
  WHERE project_id=${input.botId}`.pipe(Effect.mapError(databaseError), Effect.asVoid);
  const forget = (id: ProjectId) =>
    sql`DELETE FROM amu_bot_project_defaults WHERE project_id=${id}`.pipe(
      Effect.mapError(databaseError),
      Effect.asVoid,
    );
  const restore = Effect.fn("BotProjectDefaults.restore")(function* (
    projectId: ProjectId,
    commandId: CommandId,
    requestId?: string,
  ) {
    const [row] = yield* sql`SELECT * FROM amu_bot_project_defaults WHERE project_id=${projectId}
   AND (${requestId ?? null} IS NULL OR request_id=${requestId ?? null})`.pipe(
      Effect.mapError(databaseError),
    );
    if (!row) return;
    const saved = yield* decode(row).pipe(Effect.mapError(databaseError));
    const project = Option.getOrNull(
      yield* projects.getById(projectId).pipe(Effect.mapError(serviceError)),
    );
    if (project) {
      const title = project.title === saved.applied_title && project.title !== saved.original_title;
      const model =
        project.defaultModelSelection !== null &&
        modelSelectionsEqual(project.defaultModelSelection, saved.applied_model) &&
        (!saved.original_model ||
          !modelSelectionsEqual(project.defaultModelSelection, saved.original_model));
      if (title || model)
        yield* projects
          .update({
            projectId,
            commandId,
            ...(title ? { title: saved.original_title } : {}),
            ...(model ? { defaultModelSelection: saved.original_model } : {}),
          })
          .pipe(Effect.mapError(serviceError));
    }
    yield* forget(projectId);
  });
  return { capture, track, restore, forget };
});
