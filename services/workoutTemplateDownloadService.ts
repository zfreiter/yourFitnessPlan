import type {SupabaseClient} from "@supabase/supabase-js";
import {validateWorkoutTemplateContent} from "@/utils/workoutTemplateValidation";
import type {RemoteWorkoutTemplate} from "@/types/interfaces/workoutTemplateBaseline";
import {isUuid} from "./workoutTemplateUploadEvidence";
import {readSessionId} from "./workoutTemplateSyncSession";
import {mergeWorkoutTemplatePage} from "./workoutTemplateDownloadRepository";

const columns = "owner_id,template_id,name,description,workout_type,payload_version,content,server_revision,accepted_revision_id,created_at,updated_at,deleted_at";
const pageSize = 100;
const pageTimeoutMs = 30_000;

const timestamp = (value: unknown): value is string => typeof value === "string"
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const canonicalUuid = (value: unknown): value is string => isUuid(value) && value === value.toLowerCase();

function decodePage(value: unknown, ownerId: string, after: string | undefined) {
  if (!Array.isArray(value) || value.length > pageSize) throw new Error("Invalid remote workout template page");
  let previous = after;
  return value.map((item: unknown): RemoteWorkoutTemplate => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid remote workout template row");
    const row = item as Record<string, unknown>;
    const {template_id, name, description, content, server_revision, accepted_revision_id, created_at, updated_at, deleted_at} = row;
    if (row.owner_id !== ownerId || !canonicalUuid(template_id) || !canonicalUuid(accepted_revision_id)
      || template_id === accepted_revision_id || (previous !== undefined && template_id <= previous)
      || typeof server_revision !== "number" || !Number.isSafeInteger(server_revision) || server_revision < 1
      || typeof name !== "string" || !name || name !== name.trim()
      || (description !== null && typeof description !== "string")
      || !timestamp(created_at) || !timestamp(updated_at) || (deleted_at !== null && !timestamp(deleted_at))) {
      throw new Error("Invalid remote workout template metadata, ownership, or cursor");
    }
    validateWorkoutTemplateContent(content);
    if (row.payload_version !== content.version || row.workout_type !== content.workoutType) {
      throw new Error("Remote workout template payload does not match its metadata");
    }
    previous = template_id;
    return {ownerId, templateId: template_id, name, description, content, serverRevision: server_revision,
      acceptedRevisionId: accepted_revision_id, createdAt: created_at, updatedAt: updated_at, deletedAt: deleted_at};
  });
}

async function fetchPage(supabase: SupabaseClient, ownerId: string, after: string | undefined) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Workout template download page timed out"));
      controller.abort();
    }, pageTimeoutMs);
  });
  try {
    const query = supabase.from("workout_templates").select(columns).eq("owner_id", ownerId);
    const page = after === undefined ? query : query.gt("template_id", after);
    const {data, error} = await Promise.race([
      page.order("template_id", {ascending: true}).limit(pageSize).abortSignal(controller.signal),
      timeout,
    ]);
    if (error) throw new Error("Workout template download page failed");
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export type WorkoutTemplateDownloadCounts = {pages: number; imported: number; conflicted: number; unchanged: number};
type DownloadFailure = "session_changed" | "authentication" | "fetch_failed" | "invalid_page" | "merge_failed";

export class WorkoutTemplateDownloadInterrupted extends Error {
  constructor(readonly counts: WorkoutTemplateDownloadCounts, readonly reason: DownloadFailure, message: string) {
    super(message);
  }
}

/** A failure includes counts for committed pages. The next pass starts from the first ID. */
export async function downloadWorkoutTemplates(supabase: SupabaseClient, ownerId: string, checkSession: () => void | boolean) {
  if (!canonicalUuid(ownerId)) throw new Error("Invalid workout template download owner");
  const counts: WorkoutTemplateDownloadCounts = {pages: 0, imported: 0, conflicted: 0, unchanged: 0};
  let sessionId: string | undefined;
  let cancelled = false;
  let failure: DownloadFailure = "authentication";
  let unsubscribe: (() => void) | undefined;
  function assertCurrent() {
    try {
      if (!cancelled && checkSession() !== false) return;
    } catch {
      // Coordinator generation invalidation is also a session change.
    }
    cancelled = true;
    throw new Error("Template download session changed");
  }
  function observeSession(session: Parameters<typeof readSessionId>[0]) {
    const identity = readSessionId(session, ownerId);
    if (!identity || (sessionId && sessionId !== identity)) cancelled = true;
    else sessionId = identity;
  }

  try {
    assertCurrent();
    const {data: {subscription}} = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") cancelled = true;
      else observeSession(session);
    });
    unsubscribe = () => subscription.unsubscribe();
    const {data, error} = await supabase.auth.getSession();
    if (error) throw new Error("Could not verify template download session");
    observeSession(data.session);
    let after: string | undefined;
    while (true) {
      assertCurrent();
      failure = "fetch_failed";
      const data = await fetchPage(supabase, ownerId, after);
      assertCurrent();
      failure = "invalid_page";
      const rows = decodePage(data, ownerId, after);
      if (rows.length === 0) return counts;
      failure = "merge_failed";
      const merged = await mergeWorkoutTemplatePage(ownerId, rows, assertCurrent);
      counts.pages++;
      counts.imported += merged.imported;
      counts.conflicted += merged.conflicted;
      counts.unchanged += merged.unchanged;
      after = rows[rows.length - 1].templateId;
    }
  } catch (error) {
    throw new WorkoutTemplateDownloadInterrupted(counts, cancelled ? "session_changed" : failure,
      error instanceof Error ? error.message : "Workout template download interrupted");
  } finally {
    unsubscribe?.();
  }
}
