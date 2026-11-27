import type {WorkoutTemplateContent} from "./workoutTemplate";

export interface AcceptedTemplateBaseline {
  ownerId: string;
  templateId: string;
  localRevision: number;
  localRevisionId: string;
  serverRevision: number;
  acceptedRevisionId: string;
  source: "upload" | "pull";
}

export interface RemoteTemplateConflictEvidence {
  ownerId: string;
  templateId: string;
  serverRevision: number;
  acceptedRevisionId: string;
  name: string;
  description: string | null;
  content: WorkoutTemplateContent;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  reason: "unresolved_local_mutations" | "revision_mismatch" | "tombstone_conflict";
}

export type RemoteWorkoutTemplate = Omit<RemoteTemplateConflictEvidence, "reason">;
