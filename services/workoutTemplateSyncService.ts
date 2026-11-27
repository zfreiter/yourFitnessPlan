import type {Session, SupabaseClient} from "@supabase/supabase-js";
import type {WorkoutTemplateUploadResult} from "@/types/interfaces/workoutTemplateUpload";
import {uploadPendingWorkoutTemplates} from "./workoutTemplateUploadService";
import {
  downloadWorkoutTemplates, WorkoutTemplateDownloadInterrupted, type WorkoutTemplateDownloadCounts,
} from "./workoutTemplateDownloadService";
import {readSessionId} from "./workoutTemplateSyncSession";
import {notifyTemplateLibraryChanged} from "./workoutTemplateLibraryChanges";

export type CoordinatedTemplateDownload =
  | {status: "completed"; counts: WorkoutTemplateDownloadCounts}
  | {status: "incomplete"; counts: WorkoutTemplateDownloadCounts; reason: WorkoutTemplateDownloadInterrupted["reason"]; error: string}
  | {status: "skipped"; reason: "session_changed" | "authentication" | "upload_stopped"};

export async function uploadThenDownloadTemplates(
  supabase: SupabaseClient, ownerId: string, isCurrent: () => boolean,
): Promise<{upload?: WorkoutTemplateUploadResult; download: CoordinatedTemplateDownload}> {
  let identity: string | undefined;
  let valid = true;
  let unsubscribe: (() => void) | undefined;
  function observe(session: Session | null) {
    const next = readSessionId(session, ownerId);
    if (!next || (identity && next !== identity)) valid = false;
    else identity = next;
  }
  const current = () => valid && isCurrent();
  const sessionChanged = {status: "skipped", reason: "session_changed"} as const;
  try {
    const {data: {subscription}} = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") valid = false;
      else observe(session);
    });
    unsubscribe = () => subscription.unsubscribe();
    const {data, error} = await supabase.auth.getSession();
    if (error) return {download: {status: "skipped", reason: "authentication"}};
    observe(data.session);
    if (!current()) return {download: sessionChanged};

    const upload = await uploadPendingWorkoutTemplates(supabase, ownerId, current);
    if (!current() || upload.sessionCancelled) return {upload, download: sessionChanged};
    if (upload.stopReason) {
      return {upload, download: {status: "skipped", reason: upload.stopReason === "authentication" ? "authentication" : "upload_stopped"}};
    }

    let download: CoordinatedTemplateDownload;
    try {
      download = {status: "completed", counts: await downloadWorkoutTemplates(supabase, ownerId, current)};
    } catch (error) {
      if (!(error instanceof WorkoutTemplateDownloadInterrupted)) throw error;
      download = {status: "incomplete", counts: error.counts, reason: error.reason, error: error.message};
    }
    if ((download.counts.imported > 0 || download.counts.conflicted > 0) && current()) notifyTemplateLibraryChanged(ownerId);
    return {upload, download};
  } finally {
    unsubscribe?.();
  }
}
