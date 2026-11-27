import type {WorkoutTemplateContent} from "./workoutTemplate";
import type {TemplateOutboxOperation} from "./workoutTemplatePersistence";

export interface WorkoutTemplateUploadRequest {
  p_expected_owner: string;
  p_mutation_id: string;
  p_template_id: string;
  p_operation: TemplateOutboxOperation;
  p_expected_server_revision: number;
  p_expected_predecessor_id: string | null;
  p_revision_id: string;
  p_document: {name: string; description: string | null; content: WorkoutTemplateContent} | null;
}

export interface WorkoutTemplateUploadReceipt {
  version: 1;
  owner_id: string;
  mutation_id: string;
  template_id: string;
  operation: TemplateOutboxOperation;
  accepted_revision_id: string;
  server_revision: number;
  accepted_at: string;
  replayed: boolean;
}

export type TemplateUploadBlockedReason = "malformed" | "non_uuid_identity" | "missing_predecessor" | "conflict" | "owner_collision";
export type TemplateUploadFailure = "retryable" | "conflict";

export type TemplateUploadChainHead = {mutationId: string; templateId: string} & (
  | {status: "eligible"}
  | {status: "blocked"; reason: TemplateUploadBlockedReason}
);

export interface PreparedTemplateUpload {
  attempt: number;
  request: WorkoutTemplateUploadRequest;
}

export interface WorkoutTemplateUploadResult {
  /** Newly accepted mutations acknowledged locally, excluding replays. */
  uploaded: number;
  replayed: number;
  conflictedChains: number;
  blockedChains: number;
  retryableFailures: number;
  sessionCancelled: boolean;
  stopReason?: "authentication" | "retryable" | "unexpected";
  chainFailures: Array<{
    templateId: string;
    mutationId: string;
    reason: TemplateUploadBlockedReason | "invalid_payload" | "invalid_receipt";
  }>;
}
