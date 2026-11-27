import * as Crypto from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";
import type { WorkoutTemplateContent } from "@/types/interfaces/workoutTemplate";
import type {
  CreateWorkoutTemplateInput,
  UpdateWorkoutTemplateInput,
  WorkoutTemplate,
  TemplateOutboxEntry,
  TemplateOutboxEnvelope,
  TemplateOutboxOperation,
  TemplateOutboxState,
} from "@/types/interfaces/workoutTemplatePersistence";
import { validateWorkoutTemplateContent } from "@/utils/workoutTemplateValidation";
import { getDB } from "./database";
import { withLocalTransaction } from "./localTransaction";
import { assertCatalogTracking } from "./exerciseTracking";
import {
  WORKOUT_TEMPLATE_SCHEMA_KEY,
  WORKOUT_TEMPLATE_SCHEMA_VERSION,
} from "./workoutTemplateSchema";

import {
  WorkoutTemplatePersistenceError, WorkoutTemplateConflictError, WorkoutTemplateStoredDataError,
  decodeTemplateOutboxRow, description, identity, metadataName, object, requireValue, revision, validateStored,
  type OutboxRow,
} from "./workoutTemplateStoredData";

export {WorkoutTemplatePersistenceError, WorkoutTemplateConflictError, WorkoutTemplateStoredDataError} from "./workoutTemplateStoredData";
interface TemplateRow {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  workout_type: string;
  payload_version: number;
  content_json: string;
  revision: number;
  revision_id: string;
  server_revision: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
function encodeContent(value: unknown): string {
  validateWorkoutTemplateContent(value); // Reject NaN, etc. before JSON could coerce it.
  const json = JSON.stringify(value);
  validateWorkoutTemplateContent(JSON.parse(json));
  return json;
}
function decode(row: TemplateRow): WorkoutTemplate {
  try {
    const template = {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      description: row.description,
      workoutType: row.workout_type,
      payloadVersion: row.payload_version,
      content: JSON.parse(row.content_json),
      revision: row.revision,
      revisionId: row.revision_id,
      serverRevision: row.server_revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    } as WorkoutTemplate;
    validateStored(template);
    return template;
  } catch (error) {
    throw new WorkoutTemplateStoredDataError(error);
  }
}
export async function checkSchema(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_meta WHERE key=?",
    [WORKOUT_TEMPLATE_SCHEMA_KEY],
  );
  if (row?.value !== String(WORKOUT_TEMPLATE_SCHEMA_VERSION))
    throw new WorkoutTemplatePersistenceError(
      "SCHEMA_UNAVAILABLE",
      "Workout template schema is unavailable or unsupported",
    );
}
async function listOwnedRows(userId: string, includeDeleted = false) {
  identity(userId, "Authenticated owner");
  const db = await getDB();
  await checkSchema(db);
  return db.getAllAsync<TemplateRow>(
    `SELECT * FROM workout_templates WHERE user_id=?${includeDeleted ? "" : " AND deleted_at IS NULL"} ORDER BY name COLLATE NOCASE,id`,
    [userId],
  );
}
async function owned(
  db: SQLiteDatabase,
  userId: string,
  id: string,
): Promise<WorkoutTemplate> {
  const row = await db.getFirstAsync<TemplateRow>(
    "SELECT * FROM workout_templates WHERE id=? AND user_id=?",
    [id, userId],
  );
  if (!row)
    throw new WorkoutTemplatePersistenceError(
      "NOT_FOUND",
      "Template is unavailable for this account",
    );
  return decode(row);
}
async function editable(
  db: SQLiteDatabase,
  userId: string,
  id: string,
  expected: number,
) {
  const template = await owned(db, userId, id);
  if (template.revision !== expected)
    throw new WorkoutTemplateConflictError(expected, template.revision);
  if (template.deletedAt !== null)
    throw new WorkoutTemplatePersistenceError(
      "NOT_FOUND",
      "Template has been deleted",
    );
  requireValue(
    template.revision < Number.MAX_SAFE_INTEGER,
    "Template revision limit reached",
  );
  return template;
}
function mutationIdentities(templateId: string) {
  const revisionId = Crypto.randomUUID(),
    mutationId = Crypto.randomUUID();
  identity(revisionId, "Revision identity");
  identity(mutationId, "Mutation identity");
  requireValue(
    new Set([templateId, revisionId, mutationId]).size === 3,
    "Template identity generator returned duplicate identifiers",
  );
  return { revisionId, mutationId };
}
function timestamp() {
  return new Date().toISOString();
}
async function enqueue(
  db: SQLiteDatabase,
  template: WorkoutTemplate,
  operation: TemplateOutboxOperation,
  baseRevision: number,
  mutationId: string,
  baseRevisionId: string | null = null,
) {
  const envelope: TemplateOutboxEnvelope = {
    version: 1,
    mutationId,
    operation,
    baseRevision,
    template,
  };
  await db.runAsync(
    `INSERT INTO workout_template_outbox
    (mutation_id,user_id,template_id,operation,base_revision,revision,revision_id,envelope_version,snapshot_json,created_at,base_revision_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [
      mutationId,
      template.userId,
      template.id,
      operation,
      baseRevision,
      template.revision,
      template.revisionId,
      1,
      JSON.stringify(envelope),
      template.updatedAt,
      baseRevisionId,
    ],
  );
}
async function createInTransaction(
  db: SQLiteDatabase,
  userId: string,
  id: string,
  name: string,
  details: string | null,
  contentJson: string,
): Promise<WorkoutTemplate> {
  if (!(await db.getFirstAsync("SELECT id FROM profiles WHERE id=?", [userId])))
    throw new WorkoutTemplatePersistenceError(
      "NOT_FOUND",
      "Authenticated account profile is unavailable",
    );
  if (
    await db.getFirstAsync("SELECT id FROM workout_templates WHERE id=?", [id])
  )
    throw new WorkoutTemplatePersistenceError(
      "IDENTITY_EXISTS",
      "Template identity is already in use",
    );
  const { revisionId, mutationId } = mutationIdentities(id),
    now = timestamp(),
    content = JSON.parse(contentJson) as WorkoutTemplateContent;
  const template: WorkoutTemplate = {
    id,
    userId,
    name,
    description: details,
    workoutType: content.workoutType,
    payloadVersion: content.version,
    content,
    revision: 1,
    revisionId,
    serverRevision: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  await db.runAsync(
    `INSERT INTO workout_templates
    (id,user_id,name,description,workout_type,payload_version,content_json,revision,revision_id,server_revision,created_at,updated_at,deleted_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      userId,
      name,
      details,
      content.workoutType,
      content.version,
      contentJson,
      1,
      revisionId,
      null,
      now,
      now,
      null,
    ],
  );
  await enqueue(db, template, "create", 0, mutationId);
  return template;
}

/** Local only. The actor ID must be supplied from authenticated session state.
 * A create caller can supply a session guard to abort queued or in-progress writes.
 * No method schedules uploads or touches sync_queue.
 */

export const workoutTemplateService = {
  async create(
    userId: string,
    input: CreateWorkoutTemplateInput,
    isCurrent?: () => boolean,
  ): Promise<WorkoutTemplate> {
    identity(userId, "Authenticated owner");
    object(input, ["id", "name", "description", "content"]);
    const id = input.id === undefined ? Crypto.randomUUID() : input.id;
    identity(id, "Template identity");
    const name = metadataName(input.name),
      details = description(input.description),
      contentJson = encodeContent(input.content);
    const assertCurrent = () =>
      requireValue(
        !isCurrent || isCurrent(),
        "The active account changed while saving the template",
      );
    assertCurrent();
    return withLocalTransaction(async (db) => {
      await checkSchema(db);
      assertCurrent();
      await assertCatalogTracking(
        db,
        (JSON.parse(contentJson) as WorkoutTemplateContent).exercises,
      );
      assertCurrent();
      const template = await createInTransaction(
        db,
        userId,
        id,
        name,
        details,
        contentJson,
      );
      assertCurrent();
      return template;
    });
  },
  async get(
    userId: string,
    id: string,
    options: { includeDeleted?: boolean } = {},
  ): Promise<WorkoutTemplate | null> {
    identity(userId, "Authenticated owner");
    identity(id, "Template identity");
    const db = await getDB();
    await checkSchema(db);
    const row = await db.getFirstAsync<TemplateRow>(
      `SELECT * FROM workout_templates WHERE id=? AND user_id=?${options.includeDeleted ? "" : " AND deleted_at IS NULL"}`,
      [id, userId],
    );
    return row ? decode(row) : null;
  },
  async list(
    userId: string,
    options: { includeDeleted?: boolean } = {},
  ): Promise<WorkoutTemplate[]> {
    return (await listOwnedRows(userId, options.includeDeleted)).map(decode);
  },
  /** Read active templates for the library without returning invalid record details. */
  async listForLibrary(userId: string): Promise<{
    templates: WorkoutTemplate[];
    hasUnavailableTemplates: boolean;
  }> {
    const templates: WorkoutTemplate[] = [];
    let hasUnavailableTemplates = false;
    for (const row of await listOwnedRows(userId)) {
      try {
        templates.push(decode(row));
      } catch (error) {
        if (!(error instanceof WorkoutTemplateStoredDataError)) throw error;
        hasUnavailableTemplates = true;
      }
    }
    return { templates, hasUnavailableTemplates };
  },
  async update(
    userId: string,
    id: string,
    expectedRevision: number,
    input: UpdateWorkoutTemplateInput,
    isCurrent?: () => boolean,
  ): Promise<WorkoutTemplate> {
    identity(userId, "Authenticated owner");
    identity(id, "Template identity");
    revision(expectedRevision);
    object(input, ["name", "description", "content"]);
    const name =
      input.name === undefined ? undefined : metadataName(input.name);
    const details =
      input.description === undefined
        ? undefined
        : description(input.description);
    const contentJson =
      input.content === undefined ? undefined : encodeContent(input.content);
    requireValue(
      name !== undefined || details !== undefined || contentJson !== undefined,
      "An update must include template metadata or content",
    );
    const assertCurrent = () =>
      requireValue(
        !isCurrent || isCurrent(),
        "The active account changed while saving the template",
      );
    assertCurrent();
    return withLocalTransaction(async (db) => {
      await checkSchema(db);
      const before = await editable(db, userId, id, expectedRevision);
      assertCurrent();
      const { revisionId, mutationId } = mutationIdentities(id),
        json = contentJson ?? JSON.stringify(before.content);
      const content = JSON.parse(json) as WorkoutTemplateContent;
      if (contentJson !== undefined)
        await assertCatalogTracking(db, content.exercises);
      assertCurrent();
      const template: WorkoutTemplate = {
        ...before,
        name: name ?? before.name,
        description: details === undefined ? before.description : details,
        content,
        workoutType: content.workoutType,
        payloadVersion: content.version,
        revision: before.revision + 1,
        revisionId,
        updatedAt: timestamp(),
      };
      const result = await db.runAsync(
        `UPDATE workout_templates SET name=?,description=?,workout_type=?,payload_version=?,content_json=?,revision=?,revision_id=?,updated_at=?
        WHERE id=? AND user_id=? AND revision=? AND deleted_at IS NULL`,
        [
          template.name,
          template.description,
          template.workoutType,
          template.payloadVersion,
          json,
          template.revision,
          revisionId,
          template.updatedAt,
          id,
          userId,
          expectedRevision,
        ],
      );
      if (result.changes !== 1)
        throw new WorkoutTemplateConflictError(
          expectedRevision,
          before.revision,
        );
      await enqueue(db, template, "update", before.revision, mutationId, before.revisionId);
      assertCurrent();
      return template;
    });
  },
  async duplicate(
    userId: string,
    id: string,
    expectedRevision: number,
    newName?: string,
  ): Promise<WorkoutTemplate> {
    identity(userId, "Authenticated owner");
    identity(id, "Template identity");
    revision(expectedRevision);
    const name = newName === undefined ? undefined : metadataName(newName);
    return withLocalTransaction(async (db) => {
      await checkSchema(db);
      const source = await editable(db, userId, id, expectedRevision);
      const copyId = Crypto.randomUUID();
      identity(copyId, "Duplicate identity");
      return createInTransaction(
        db,
        userId,
        copyId,
        name ?? `${source.name} (copy)`,
        source.description,
        JSON.stringify(source.content),
      );
    });
  },
  async delete(
    userId: string,
    id: string,
    expectedRevision: number,
  ): Promise<WorkoutTemplate> {
    identity(userId, "Authenticated owner");
    identity(id, "Template identity");
    revision(expectedRevision);
    return withLocalTransaction(async (db) => {
      await checkSchema(db);
      const before = await editable(db, userId, id, expectedRevision);
      const { revisionId, mutationId } = mutationIdentities(id),
        now = timestamp();
      const template: WorkoutTemplate = {
        ...before,
        revision: before.revision + 1,
        revisionId,
        updatedAt: now,
        deletedAt: now,
      };
      const result = await db.runAsync(
        `UPDATE workout_templates SET revision=?,revision_id=?,updated_at=?,deleted_at=? WHERE id=? AND user_id=? AND revision=? AND deleted_at IS NULL`,
        [template.revision, revisionId, now, now, id, userId, expectedRevision],
      );
      if (result.changes !== 1)
        throw new WorkoutTemplateConflictError(
          expectedRevision,
          before.revision,
        );
      await enqueue(db, template, "delete", before.revision, mutationId, before.revisionId);
      return template;
    });
  },
  async listOutbox(
    userId: string,
    state: TemplateOutboxState = "pending",
  ): Promise<TemplateOutboxEntry[]> {
    identity(userId, "Authenticated owner");
    requireValue(
      ["pending", "in_flight", "acknowledged", "conflict"].includes(state),
      "Invalid outbox state",
    );
    const db = await getDB();
    await checkSchema(db);
    const rows = await db.getAllAsync<OutboxRow>(
      "SELECT * FROM workout_template_outbox WHERE user_id=? AND state=? ORDER BY id",
      [userId, state],
    );
    return rows.map(row => decodeTemplateOutboxRow(row, userId));
  },
};
