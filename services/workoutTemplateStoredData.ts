import type {
  TemplateOutboxEntry, TemplateOutboxEnvelope, TemplateOutboxOperation, TemplateOutboxState, WorkoutTemplate,
} from "@/types/interfaces/workoutTemplatePersistence";
import {validateWorkoutTemplateContent} from "@/utils/workoutTemplateValidation";

type ErrorCode =
  | "INVALID_ARGUMENT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "IDENTITY_EXISTS"
  | "INVALID_STORED_DATA"
  | "SCHEMA_UNAVAILABLE";
export class WorkoutTemplatePersistenceError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorkoutTemplatePersistenceError";
  }
}
export class WorkoutTemplateConflictError extends WorkoutTemplatePersistenceError {
  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number,
  ) {
    super(
      "CONFLICT",
      "This template changed. Reload and review it before saving or deleting.",
    );
    this.name = "WorkoutTemplateConflictError";
  }
}
export class WorkoutTemplateStoredDataError extends WorkoutTemplatePersistenceError {
  constructor(readonly cause: unknown) {
    super(
      "INVALID_STORED_DATA",
      "Stored template data is invalid or unsupported and has been preserved.",
    );
    this.name = "WorkoutTemplateStoredDataError";
  }
}
export interface OutboxRow {
  id: number;
  mutation_id: string;
  user_id: string;
  template_id: string;
  operation: TemplateOutboxOperation;
  base_revision: number;
  base_revision_id: string | null;
  revision: number;
  revision_id: string;
  envelope_version: number;
  snapshot_json: string;
  state: TemplateOutboxState;
  attempt_count: number;
  created_at: string;
}
export function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition)
    throw new WorkoutTemplatePersistenceError("INVALID_ARGUMENT", message);
}
export function identity(value: unknown, label: string): asserts value is string {
  requireValue(
    typeof value === "string" && value.trim().length > 0,
    `${label} is required`,
  );
}
export function revision(value: unknown): asserts value is number {
  requireValue(
    Number.isSafeInteger(value) && (value as number) >= 1,
    "A positive expected revision is required",
  );
}
export function metadataName(value: unknown): string {
  identity(value, "Template name");
  return value.trim();
}
export function description(value: unknown): string | null {
  requireValue(
    value == null || typeof value === "string",
    "Template description must be text or null",
  );
  return value == null ? null : (value as string);
}
export function object(
  value: unknown,
  fields: string[],
): asserts value is Record<string, unknown> {
  requireValue(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
    "Template input must be a plain object",
  );
  requireValue(
    Object.keys(value).every((key) => fields.includes(key)),
    "Unexpected template mutation field",
  );
}
export function validateStored(template: WorkoutTemplate) {
  object(template, [
    "id",
    "userId",
    "name",
    "description",
    "workoutType",
    "payloadVersion",
    "content",
    "revision",
    "revisionId",
    "serverRevision",
    "createdAt",
    "updatedAt",
    "deletedAt",
  ]);
  identity(template.id, "Stored template identity");
  identity(template.userId, "Stored owner");
  requireValue(
    metadataName(template.name) === template.name,
    "Invalid stored name",
  );
  requireValue(
    template.description === null || typeof template.description === "string",
    "Invalid stored description",
  );
  revision(template.revision);
  identity(template.revisionId, "Stored revision identity");
  requireValue(
    template.serverRevision === null ||
      (Number.isSafeInteger(template.serverRevision) &&
        template.serverRevision >= 0),
    "Invalid stored server revision",
  );
  for (const value of [template.createdAt, template.updatedAt])
    requireValue(
      typeof value === "string" && Number.isFinite(Date.parse(value)),
      "Invalid stored timestamp",
    );
  requireValue(
    template.deletedAt === null ||
      (typeof template.deletedAt === "string" &&
        Number.isFinite(Date.parse(template.deletedAt))),
    "Invalid tombstone",
  );
  validateWorkoutTemplateContent(template.content);
  requireValue(
    template.payloadVersion === template.content.version &&
      template.workoutType === template.content.workoutType,
    "Stored payload metadata does not match its content",
  );
}
export function decodeTemplateOutboxRow(row: OutboxRow, userId: string): TemplateOutboxEntry {
  try {
    const envelope = JSON.parse(
      row.snapshot_json,
    ) as TemplateOutboxEnvelope;
    object(envelope, [
      "version",
      "mutationId",
      "operation",
      "baseRevision",
      "template",
    ]);
    identity(envelope.mutationId, "Stored mutation identity");
    requireValue(
      Number.isSafeInteger(row.id) &&
        row.id > 0 &&
        ["pending", "in_flight", "acknowledged", "conflict"].includes(row.state) &&
        Number.isSafeInteger(row.base_revision) &&
        row.base_revision >= 0,
      "Invalid outbox metadata",
    );
    requireValue(
      envelope && row.envelope_version === 1 && envelope.version === 1,
      "Unsupported outbox envelope",
    );
    validateStored(envelope.template);
    requireValue(
      envelope.mutationId === row.mutation_id &&
        envelope.operation === row.operation &&
        envelope.baseRevision === row.base_revision &&
        envelope.template.id === row.template_id &&
        envelope.template.userId === userId &&
        row.user_id === userId &&
        envelope.template.revision === row.revision &&
        envelope.template.revisionId === row.revision_id &&
        row.revision === row.base_revision + 1 &&
        envelope.template.updatedAt === row.created_at &&
        Number.isSafeInteger(row.attempt_count) &&
        row.attempt_count >= 0,
      "Outbox identity or revision mismatch",
    );
    requireValue(
      row.operation === "create"
        ? row.base_revision === 0 && envelope.template.deletedAt === null
        : row.base_revision >= 1 &&
            (row.operation === "delete"
              ? envelope.template.deletedAt !== null
              : row.operation === "update" &&
                envelope.template.deletedAt === null),
      "Invalid outbox operation",
    );
    return {
      id: row.id,
      mutationId: row.mutation_id,
      userId: row.user_id,
      templateId: row.template_id,
      operation: row.operation,
      baseRevision: row.base_revision,
      revision: row.revision,
      revisionId: row.revision_id,
      state: row.state,
      attemptCount: row.attempt_count,
      createdAt: row.created_at,
      envelope,
    };
  } catch (error) {
    throw new WorkoutTemplateStoredDataError(error);
  }
}
