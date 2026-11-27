import type {TemplateOutboxEntry} from "@/types/interfaces/workoutTemplatePersistence";
import type {WorkoutTemplateUploadReceipt, WorkoutTemplateUploadRequest} from "@/types/interfaces/workoutTemplateUpload";

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);
export const sameUuid = (value: unknown, expected: string) => isUuid(value) && value.toLowerCase() === expected.toLowerCase();

type ReceiptIdentity = Omit<WorkoutTemplateUploadReceipt, "version" | "accepted_at" | "replayed">;

export function validateTemplateUploadReceipt(value: unknown, request: WorkoutTemplateUploadRequest) {
  return validateReceipt(value, {
    owner_id: request.p_expected_owner, mutation_id: request.p_mutation_id, template_id: request.p_template_id,
    operation: request.p_operation, accepted_revision_id: request.p_revision_id,
    server_revision: request.p_expected_server_revision + 1,
  });
}

export function validateReceipt(value: unknown, expected: ReceiptIdentity): WorkoutTemplateUploadReceipt {
  const receipt = value as Partial<WorkoutTemplateUploadReceipt> | null;
  if (!receipt || receipt.version !== 1 || !sameUuid(receipt.owner_id, expected.owner_id)
    || !sameUuid(receipt.mutation_id, expected.mutation_id) || !sameUuid(receipt.template_id, expected.template_id)
    || receipt.operation !== expected.operation || !sameUuid(receipt.accepted_revision_id, expected.accepted_revision_id)
    || receipt.server_revision !== expected.server_revision || typeof receipt.replayed !== "boolean"
    || typeof receipt.accepted_at !== "string" || !Number.isFinite(Date.parse(receipt.accepted_at))) {
    throw new Error("Template upload receipt does not match the frozen request");
  }
  const {version, owner_id, mutation_id, template_id, operation, accepted_revision_id, server_revision, accepted_at, replayed} = receipt;
  return {version, owner_id, mutation_id, template_id, operation, accepted_revision_id, server_revision, accepted_at, replayed} as WorkoutTemplateUploadReceipt;
}

export function buildTemplateUploadRequest(
  entry: TemplateOutboxEntry, remoteRevision: number, predecessorId: string | null,
): WorkoutTemplateUploadRequest {
  const {name, description, content} = entry.envelope.template;
  return {
    p_expected_owner: entry.userId,
    p_mutation_id: entry.mutationId,
    p_template_id: entry.templateId,
    p_operation: entry.operation,
    p_expected_server_revision: remoteRevision,
    p_expected_predecessor_id: predecessorId,
    p_revision_id: entry.revisionId,
    p_document: entry.operation === "delete" ? null : {name, description, content},
  };
}
