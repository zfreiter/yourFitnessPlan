import type { TemplateWorkoutType, WorkoutTemplateContent } from "./workoutTemplate";

export interface WorkoutTemplate {
  id: string;
  userId: string;
  /** Library display name, independent of content.name (starting workout name). */
  name: string;
  description: string | null;
  workoutType: TemplateWorkoutType;
  payloadVersion: 1;
  content: WorkoutTemplateContent;
  revision: number;
  revisionId: string;
  serverRevision: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface CreateWorkoutTemplateInput {
  /** Optional stable client identity for callers that must reconcile a retry. */
  id?: string;
  name: string;
  description?: string | null;
  content: unknown;
}
export interface UpdateWorkoutTemplateInput {
  name?: string;
  description?: string | null;
  content?: unknown;
}
export type TemplateOutboxOperation = "create" | "update" | "delete";
export type TemplateOutboxState = "pending" | "in_flight" | "acknowledged" | "conflict";
export interface TemplateOutboxEnvelope {
  version: 1;
  mutationId: string;
  operation: TemplateOutboxOperation;
  baseRevision: number;
  template: WorkoutTemplate;
}
export interface TemplateOutboxEntry {
  id: number;
  mutationId: string;
  userId: string;
  templateId: string;
  operation: TemplateOutboxOperation;
  baseRevision: number;
  revision: number;
  revisionId: string;
  state: TemplateOutboxState;
  attemptCount: number;
  createdAt: string;
  envelope: TemplateOutboxEnvelope;
}
