import type {Session, SupabaseClient} from "@supabase/supabase-js";
import type {WorkoutTemplateUploadRequest, WorkoutTemplateUploadResult} from "@/types/interfaces/workoutTemplateUpload";
import {
  TemplateUploadBlockedError, validateTemplateUploadReceipt, workoutTemplateUploadRepository as repository,
} from "./workoutTemplateUploadRepository";
import {readSessionId} from "./workoutTemplateSyncSession";

type CheckSession = () => void | boolean;
type ChainFailure = WorkoutTemplateUploadResult["chainFailures"][number];
const rpcTimeoutMs = 30_000;

function classifyFailure(status: number, code: string | undefined) {
  if (status === 401 || status === 403 || code === "42501" || code?.startsWith("28")) return "authentication";
  if (code === "PT409" && status === 409) return "conflict";
  if (status === 413 || code === "PGRST102" || code?.startsWith("22")) return "invalid_payload";
  if ([0, 408, 429, 502, 503, 504].includes(status) || code === "57014" || code?.startsWith("08")) return "retryable";
  return "unexpected";
}

async function sendMutation(supabase: SupabaseClient, request: WorkoutTemplateUploadRequest) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Template upload timed out"));
      controller.abort();
    }, rpcTimeoutMs);
  });
  try {
    return await Promise.race([supabase.rpc("apply_workout_template_mutation_v1", request).abortSignal(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** One explicit pass. The caller supplies the guard for the captured owner and session generation. */
export async function uploadPendingWorkoutTemplates(
  supabase: SupabaseClient, ownerId: string, checkSession: CheckSession,
): Promise<WorkoutTemplateUploadResult> {
  const result: WorkoutTemplateUploadResult = {
    uploaded: 0, replayed: 0, conflictedChains: 0, blockedChains: 0,
    retryableFailures: 0, sessionCancelled: false, chainFailures: [],
  };
  const stoppedChains = new Set<string>();
  let sessionId: string | undefined;
  let unsubscribe: (() => void) | undefined;

  function observeSession(session: Session | null) {
    const nextId = readSessionId(session, ownerId);
    if (!nextId || (sessionId && nextId !== sessionId)) result.sessionCancelled = true;
    else sessionId = nextId;
  }

  function isCurrent() {
    if (!result.sessionCancelled) {
      try {
        if (checkSession() === false) result.sessionCancelled = true;
      } catch {
        result.sessionCancelled = true;
      }
    }
    return !result.sessionCancelled;
  }

  function block(head: Omit<ChainFailure, "reason">, reason: ChainFailure["reason"]) {
    stoppedChains.add(head.templateId);
    if (reason === "conflict") result.conflictedChains++;
    else result.blockedChains++;
    result.chainFailures.push({templateId: head.templateId, mutationId: head.mutationId, reason});
  }

  try {
    if (!isCurrent()) return result;
    const {data: {subscription}} = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") result.sessionCancelled = true;
      else observeSession(session);
    });
    unsubscribe = () => subscription.unsubscribe();
    const {data, error} = await supabase.auth.getSession();
    if (!isCurrent()) return result;
    if (error) {
      result.stopReason = "authentication";
      return result;
    }
    observeSession(data.session);
    if (!isCurrent()) return result;

    const boundary = await repository.capturePendingBoundary(ownerId);
    let advanced = true;
    while (advanced && isCurrent()) {
      advanced = false;
      const heads = await repository.listChainHeads(ownerId, boundary);
      for (const head of heads) {
        if (!isCurrent()) return result;
        if (stoppedChains.has(head.templateId)) continue;
        if (head.status === "blocked") {
          block(head, head.reason);
          continue;
        }

        let prepared;
        try {
          prepared = await repository.prepare(ownerId, head.mutationId, isCurrent);
        } catch (cause) {
          if (!isCurrent()) return result;
          if (!(cause instanceof TemplateUploadBlockedError)) throw cause;
          block(head, cause.reason);
          continue;
        }
        if (!isCurrent()) return result;
        let response;
        try {
          response = await sendMutation(supabase, prepared.request);
        } catch {
          // The RPC may have committed. Keep the frozen in-flight request for replay.
          if (isCurrent()) {
            result.retryableFailures++;
            result.stopReason = "retryable";
          }
          return result;
        }
        if (!isCurrent()) return result;

        if (!response || !Number.isInteger(response.status) || (response.error && response.data != null)) {
          result.retryableFailures++;
          result.stopReason = "retryable";
          return result;
        }
        if (response.error || response.status < 200 || response.status >= 300) {
          const failure = classifyFailure(response.status, response.error?.code);
          if (failure === "conflict") {
            await repository.recordFailure(ownerId, head.mutationId, prepared.attempt, "conflict", isCurrent);
            block(head, failure);
            continue;
          }
          if (failure === "invalid_payload") {
            block(head, failure);
            continue;
          }
          if (failure === "retryable") result.retryableFailures++;
          result.stopReason = failure;
          return result;
        }

        let receipt;
        try {
          receipt = validateTemplateUploadReceipt(response.data, prepared.request);
        } catch {
          // Missing or mismatched evidence cannot resolve an in-flight mutation.
          block(head, "invalid_receipt");
          continue;
        }
        if (!isCurrent()) return result;
        await repository.acknowledge(ownerId, head.mutationId, prepared.attempt, receipt, isCurrent);
        if (receipt.replayed) result.replayed++;
        else result.uploaded++;
        advanced = true;
      }
    }
  } catch {
    if (isCurrent()) result.stopReason = "unexpected";
  } finally {
    unsubscribe?.();
  }
  return result;
}
