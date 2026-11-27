import type {SQLiteDatabase} from "expo-sqlite";
import type {
  PreparedTemplateUpload, TemplateUploadBlockedReason, TemplateUploadChainHead, TemplateUploadFailure,
  WorkoutTemplateUploadRequest,
} from "@/types/interfaces/workoutTemplateUpload";
import {getDB} from "./database";
import {withLocalTransaction} from "./localTransaction";
import {checkSchema} from "./workoutTemplateService";
import {decodeTemplateOutboxRow, type OutboxRow} from "./workoutTemplateStoredData";
import {buildTemplateUploadRequest, isUuid, sameUuid, validateReceipt, validateTemplateUploadReceipt} from "./workoutTemplateUploadEvidence";
import {storeAcceptedTemplateBaseline} from "./workoutTemplateBaselineRepository";

export {validateTemplateUploadReceipt} from "./workoutTemplateUploadEvidence";

interface UploadRow extends OutboxRow {
  template_revision: number | null;
  template_revision_id: string | null;
  request_json: string | null;
  receipt_json: string | null;
  predecessor_id: string | null;
  predecessor_mutation_id: string | null;
  predecessor_operation: OutboxRow["operation"] | null;
  predecessor_receipt_json: string | null;
  predecessor_server_revision: number | null;
  pull_local_revision: number | null;
  pull_local_revision_id: string | null;
  pull_server_revision: number | null;
  pull_accepted_revision_id: string | null;
  owner_collision: number;
}

const chainHeads = `SELECT queued.*, template.revision AS template_revision,
    template.revision_id AS template_revision_id, upload.request_json, upload.receipt_json,
    predecessor.revision_id AS predecessor_id, predecessor.mutation_id AS predecessor_mutation_id,
    predecessor.operation AS predecessor_operation, accepted.receipt_json AS predecessor_receipt_json,
    accepted.accepted_server_revision AS predecessor_server_revision,
    baseline.local_revision AS pull_local_revision, baseline.local_revision_id AS pull_local_revision_id,
    baseline.server_revision AS pull_server_revision, baseline.accepted_revision_id AS pull_accepted_revision_id,
    EXISTS(SELECT 1 FROM workout_templates AS other WHERE other.id=queued.template_id COLLATE NOCASE
      AND other.user_id<>queued.user_id) AS owner_collision
  FROM workout_template_outbox AS queued
  LEFT JOIN workout_templates AS template ON template.id=queued.template_id AND template.user_id=queued.user_id
  LEFT JOIN workout_template_uploads AS upload ON upload.mutation_id=queued.mutation_id
  LEFT JOIN workout_template_outbox AS predecessor ON predecessor.user_id=queued.user_id
    AND predecessor.template_id=queued.template_id AND predecessor.revision=queued.base_revision
    AND predecessor.state='acknowledged'
  LEFT JOIN workout_template_uploads AS accepted ON accepted.mutation_id=predecessor.mutation_id
  LEFT JOIN workout_template_baselines AS baseline ON baseline.user_id=queued.user_id
    AND baseline.template_id=queued.template_id AND baseline.source='pull'
  WHERE queued.user_id=? AND queued.state<>'acknowledged' AND NOT EXISTS (
    SELECT 1 FROM workout_template_outbox AS earlier
    WHERE earlier.user_id=queued.user_id AND earlier.template_id=queued.template_id
      AND earlier.revision<queued.revision AND earlier.state<>'acknowledged'
  )`;


export class TemplateUploadBlockedError extends Error {
  constructor(readonly reason: TemplateUploadBlockedReason) {
    super(`Template upload blocked: ${reason}`);
    this.name = "TemplateUploadBlockedError";
  }
}

function resolvePredecessor(row: UploadRow) {
  if (row.predecessor_id === null) {
    if (row.base_revision_id === null || row.pull_local_revision !== row.base_revision
      || row.pull_local_revision_id !== row.base_revision_id || row.pull_server_revision === null || row.pull_accepted_revision_id === null) {
      throw new TemplateUploadBlockedError("missing_predecessor");
    }
    if (!isUuid(row.base_revision_id)) throw new TemplateUploadBlockedError("non_uuid_identity");
    return {id: row.pull_accepted_revision_id, revision: row.pull_server_revision};
  }

  const revision = row.predecessor_server_revision;
  if (row.predecessor_mutation_id === null || row.predecessor_operation === null
    || row.predecessor_receipt_json === null || revision === null) throw new TemplateUploadBlockedError("missing_predecessor");
  if (!isUuid(row.predecessor_mutation_id)) throw new TemplateUploadBlockedError("non_uuid_identity");
  if (row.base_revision_id !== null && row.base_revision_id !== row.predecessor_id) throw new TemplateUploadBlockedError("malformed");
  try {
    validateReceipt(JSON.parse(row.predecessor_receipt_json), {
      owner_id: row.user_id, mutation_id: row.predecessor_mutation_id, template_id: row.template_id,
      operation: row.predecessor_operation, accepted_revision_id: row.predecessor_id, server_revision: revision,
    });
  } catch {
    throw new TemplateUploadBlockedError("malformed");
  }
  return {id: row.predecessor_id, revision};
}

function resolveRequest(row: UploadRow, ownerId: string): WorkoutTemplateUploadRequest {
  let entry;
  try {
    entry = decodeTemplateOutboxRow(row, ownerId);
  } catch {
    throw new TemplateUploadBlockedError("malformed");
  }
  if (!isUuid(ownerId) || !isUuid(entry.mutationId) || !isUuid(entry.templateId) || !isUuid(entry.revisionId)) {
    throw new TemplateUploadBlockedError("non_uuid_identity");
  }
  if (row.owner_collision) throw new TemplateUploadBlockedError("owner_collision");
  const identities = [entry.mutationId, entry.templateId, entry.revisionId].map(id => id.toLowerCase());
  if (new Set(identities).size !== identities.length || row.template_revision === null || row.template_revision < entry.revision
    || (row.template_revision === entry.revision && row.template_revision_id !== entry.revisionId)
    || row.receipt_json !== null || (entry.state === "in_flight" && row.request_json === null)) {
    throw new TemplateUploadBlockedError("malformed");
  }
  if (entry.state === "conflict") throw new TemplateUploadBlockedError("conflict");

  let remoteRevision = 0;
  let predecessorId = null;
  if (entry.operation !== "create") {
    const {id, revision} = resolvePredecessor(row);
    if (!isUuid(id)) throw new TemplateUploadBlockedError("non_uuid_identity");
    if (!Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER
      || sameUuid(entry.revisionId, id)) throw new TemplateUploadBlockedError("malformed");
    remoteRevision = revision;
    predecessorId = id;
  }

  const request = buildTemplateUploadRequest(entry, remoteRevision, predecessorId);
  if (row.request_json === null) return request;
  // Reload the original request. If its binding or immutable snapshot disagrees,
  // stop the chain instead of changing the server fingerprint under the same ID.
  if (JSON.stringify(request) !== row.request_json) throw new TemplateUploadBlockedError("malformed");
  return JSON.parse(row.request_json) as WorkoutTemplateUploadRequest;
}


async function getHead(db: SQLiteDatabase, ownerId: string, mutationId: string) {
  const row = await db.getFirstAsync<UploadRow>(`${chainHeads} AND queued.mutation_id=?`, [ownerId, mutationId]);
  if (!row) throw new Error("Template mutation is not an active chain head for this owner");
  return row;
}

function checkAttempt(row: UploadRow, attempt: number) {
  if (row.state !== "in_flight" || row.attempt_count !== attempt) throw new Error("Template upload attempt is no longer current");
}

function changeUpload<T>(isCurrent: () => boolean, write: (db: SQLiteDatabase) => Promise<T>) {
  return withLocalTransaction(async db => {
    if (!isCurrent()) throw new Error("Template upload session changed");
    await checkSchema(db);
    const result = await write(db);
    if (!isCurrent()) throw new Error("Template upload session changed");
    return result;
  });
}

export const workoutTemplateUploadRepository = {
  async capturePendingBoundary(ownerId: string): Promise<number> {
    const db = await getDB();
    await checkSchema(db);
    const row = await db.getFirstAsync<{last_id: number}>(`SELECT COALESCE(MAX(id), 0) AS last_id
      FROM workout_template_outbox WHERE user_id=? AND state<>'acknowledged'`, [ownerId]);
    return row?.last_id ?? 0;
  },

  async listChainHeads(ownerId: string, lastId?: number): Promise<TemplateUploadChainHead[]> {
    const db = await getDB();
    await checkSchema(db);
    const rows = lastId === undefined
      ? await db.getAllAsync<UploadRow>(`${chainHeads} ORDER BY queued.id`, [ownerId])
      : await db.getAllAsync<UploadRow>(`${chainHeads} AND queued.id<=? ORDER BY queued.id`, [ownerId, lastId]);
    return rows.map(row => {
      const identity = {mutationId: row.mutation_id, templateId: row.template_id};
      try {
        resolveRequest(row, ownerId);
        return {...identity, status: "eligible"};
      } catch (error) {
        if (!(error instanceof TemplateUploadBlockedError)) throw error;
        return {...identity, status: "blocked", reason: error.reason};
      }
    });
  },

  prepare(ownerId: string, mutationId: string, isCurrent: () => boolean): Promise<PreparedTemplateUpload> {
    return changeUpload(isCurrent, async db => {
      const row = await getHead(db, ownerId, mutationId);
      const request = resolveRequest(row, ownerId);
      const attempt = row.attempt_count + 1;
      if (!Number.isSafeInteger(attempt)) throw new TemplateUploadBlockedError("malformed");
      if (row.request_json === null) {
        const frozen = await db.runAsync("INSERT INTO workout_template_uploads (mutation_id,request_json) VALUES (?,?)", [mutationId, JSON.stringify(request)]);
        if (frozen.changes !== 1) throw new Error("Template upload request could not be frozen");
      }
      const prepared = await db.runAsync("UPDATE workout_template_outbox SET state='in_flight', attempt_count=? WHERE user_id=? AND mutation_id=?", [attempt, ownerId, mutationId]);
      if (prepared.changes !== 1) throw new Error("Template upload attempt could not be prepared");
      return {attempt, request};
    });
  },

  acknowledge(ownerId: string, mutationId: string, attempt: number, receipt: unknown, isCurrent: () => boolean) {
    return changeUpload(isCurrent, async db => {
      const row = await getHead(db, ownerId, mutationId);
      checkAttempt(row, attempt);
      const accepted = validateTemplateUploadReceipt(receipt, resolveRequest(row, ownerId));
      const evidence = await db.runAsync(`UPDATE workout_template_uploads SET receipt_json=?, accepted_server_revision=?, last_failure=NULL
        WHERE mutation_id=?`, [JSON.stringify(accepted), accepted.server_revision, mutationId]);
      if (evidence.changes !== 1) throw new Error("Template upload receipt could not be stored");
      const acknowledgment = await db.runAsync("UPDATE workout_template_outbox SET state='acknowledged' WHERE user_id=? AND mutation_id=?", [ownerId, mutationId]);
      if (acknowledgment.changes !== 1) throw new Error("Template mutation could not be acknowledged");
      await storeAcceptedTemplateBaseline(db, {ownerId, templateId: row.template_id, localRevision: row.revision,
        localRevisionId: row.revision_id, serverRevision: accepted.server_revision,
        acceptedRevisionId: accepted.accepted_revision_id, source: "upload"});
      // The live template may already be newer. Only its accepted baseline advances.
      return {localRevision: row.revision, localRevisionId: row.revision_id, serverRevision: accepted.server_revision};
    });
  },

  recordFailure(ownerId: string, mutationId: string, attempt: number, failure: TemplateUploadFailure, isCurrent: () => boolean) {
    return changeUpload(isCurrent, async db => {
      const row = await getHead(db, ownerId, mutationId);
      checkAttempt(row, attempt);
      resolveRequest(row, ownerId);
      if (failure !== "retryable" && failure !== "conflict") throw new Error("Invalid template upload failure kind");
      await db.runAsync("UPDATE workout_template_uploads SET last_failure=? WHERE mutation_id=?", [failure, mutationId]);
      await db.runAsync("UPDATE workout_template_outbox SET state=? WHERE user_id=? AND mutation_id=?", [
        failure === "retryable" ? "pending" : "conflict", ownerId, mutationId,
      ]);
    });
  },
};
