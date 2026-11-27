import type {SQLiteDatabase} from "expo-sqlite";
import type {AcceptedTemplateBaseline, RemoteTemplateConflictEvidence} from "@/types/interfaces/workoutTemplateBaseline";
import type {WorkoutTemplateUploadRequest} from "@/types/interfaces/workoutTemplateUpload";
import {validateWorkoutTemplateContent} from "@/utils/workoutTemplateValidation";
import {decodeTemplateOutboxRow, type OutboxRow} from "./workoutTemplateStoredData";
import {buildTemplateUploadRequest, isUuid, sameUuid, validateTemplateUploadReceipt} from "./workoutTemplateUploadEvidence";

const positiveRevision = (value: number) => Number.isSafeInteger(value) && value >= 1;
const validTimestamp = (value: string) => typeof value === "string" && Number.isFinite(Date.parse(value));

export function validateAcceptedTemplateBaseline(baseline: AcceptedTemplateBaseline) {
  if (!isUuid(baseline.ownerId) || !isUuid(baseline.templateId) || !isUuid(baseline.localRevisionId)
    || !isUuid(baseline.acceptedRevisionId) || !positiveRevision(baseline.localRevision) || !positiveRevision(baseline.serverRevision)
    || (baseline.source !== "pull" && baseline.source !== "upload")
    || (baseline.source === "upload" && !sameUuid(baseline.acceptedRevisionId, baseline.localRevisionId))) {
    throw new Error("Invalid accepted workout template baseline");
  }
  return baseline;
}

/** Use the transaction handle when checking an identity before an import or write. */
export async function assertTemplateIdentityAvailable(db: SQLiteDatabase, ownerId: string, templateId: string) {
  if (!isUuid(ownerId) || !isUuid(templateId)) throw new Error("Invalid workout template identity");
  const collision = await db.getFirstAsync(`SELECT 1 FROM workout_templates
    WHERE id=? COLLATE NOCASE AND user_id<>?`, [templateId, ownerId]);
  if (collision) throw new Error("Workout template identity is already used by another owner");
}

export async function getAcceptedTemplateBaseline(db: SQLiteDatabase, ownerId: string, templateId: string) {
  // The lookup remains owner-scoped even when another owner has this ID.
  const baseline = await db.getFirstAsync<AcceptedTemplateBaseline>(`SELECT user_id AS ownerId, template_id AS templateId,
    local_revision AS localRevision, local_revision_id AS localRevisionId, server_revision AS serverRevision,
    accepted_revision_id AS acceptedRevisionId, source FROM workout_template_baselines WHERE user_id=? AND template_id=?`, [ownerId, templateId]);
  return baseline ? validateAcceptedTemplateBaseline(baseline) : null;
}

async function upsertBaseline(db: SQLiteDatabase, baseline: AcceptedTemplateBaseline) {
  const result = await db.runAsync(`INSERT INTO workout_template_baselines
    (user_id, template_id, local_revision, local_revision_id, server_revision, accepted_revision_id, source)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, template_id) DO UPDATE SET
      local_revision=excluded.local_revision, local_revision_id=excluded.local_revision_id,
      server_revision=excluded.server_revision, accepted_revision_id=excluded.accepted_revision_id, source=excluded.source
    WHERE excluded.local_revision > workout_template_baselines.local_revision
      AND excluded.server_revision > workout_template_baselines.server_revision`, [
    baseline.ownerId, baseline.templateId, baseline.localRevision, baseline.localRevisionId,
    baseline.serverRevision, baseline.acceptedRevisionId, baseline.source,
  ]);
  return result.changes;
}

/** The caller supplies the transaction that applies the pull or acknowledges the upload. */
export async function storeAcceptedTemplateBaseline(db: SQLiteDatabase, baseline: AcceptedTemplateBaseline) {
  validateAcceptedTemplateBaseline(baseline);
  await assertTemplateIdentityAvailable(db, baseline.ownerId, baseline.templateId);
  if (baseline.source === "pull") {
    const exact = await db.getFirstAsync(`SELECT 1 FROM workout_templates AS template
      WHERE id=? AND user_id=? AND revision=? AND revision_id=? AND NOT EXISTS (
        SELECT 1 FROM workout_template_outbox AS queued
        WHERE queued.user_id=template.user_id AND queued.template_id=template.id AND queued.state<>'acknowledged'
      )`, [baseline.templateId, baseline.ownerId, baseline.localRevision, baseline.localRevisionId]);
    if (!exact) throw new Error("Pull baseline does not match a clean saved template");
  }
  if (await upsertBaseline(db, baseline) !== 1) throw new Error("Accepted workout template baseline did not advance");
}

/** Preserve the newest valid conflicting snapshot without changing the accepted baseline. */
export async function storeRemoteTemplateConflict(db: SQLiteDatabase, ownerId: string, evidence: RemoteTemplateConflictEvidence) {
  if (ownerId !== evidence.ownerId || !isUuid(evidence.acceptedRevisionId) || !positiveRevision(evidence.serverRevision)
    || typeof evidence.name !== "string" || !evidence.name.trim()
    || (evidence.description !== null && typeof evidence.description !== "string")
    || !validTimestamp(evidence.createdAt) || !validTimestamp(evidence.updatedAt)
    || (evidence.deletedAt !== null && !validTimestamp(evidence.deletedAt))
    || !["unresolved_local_mutations", "revision_mismatch", "tombstone_conflict"].includes(evidence.reason)) {
    throw new Error("Invalid remote workout template conflict evidence");
  }
  validateWorkoutTemplateContent(evidence.content);
  await assertTemplateIdentityAvailable(db, ownerId, evidence.templateId);
  const {changes} = await db.runAsync(`INSERT INTO workout_template_remote_conflicts
    (user_id, template_id, server_revision, accepted_revision_id, snapshot_json)
    SELECT ?, ?, ?, ?, ? FROM workout_templates WHERE user_id=? AND id=?
    ON CONFLICT(user_id, template_id) DO UPDATE SET server_revision=excluded.server_revision,
      accepted_revision_id=excluded.accepted_revision_id, snapshot_json=excluded.snapshot_json
    WHERE excluded.server_revision > workout_template_remote_conflicts.server_revision`, [
    ownerId, evidence.templateId, evidence.serverRevision, evidence.acceptedRevisionId, JSON.stringify(evidence), ownerId, evidence.templateId,
  ]);
  return changes === 1;
}

interface ReceiptBackfillRow extends OutboxRow {
  request_json: string;
  receipt_json: string;
  accepted_server_revision: number;
}

function baselineFromReceipt(row: ReceiptBackfillRow): AcceptedTemplateBaseline | undefined {
  try {
    const entry = decodeTemplateOutboxRow(row, row.user_id);
    const request = JSON.parse(row.request_json) as WorkoutTemplateUploadRequest;
    if (!isUuid(entry.mutationId)) return;
    const {p_expected_server_revision: revision, p_expected_predecessor_id: predecessor} = request;
    const validBase = entry.operation === "create" ? revision === 0 && predecessor === null
      : positiveRevision(revision) && isUuid(predecessor);
    if (!validBase || JSON.stringify(buildTemplateUploadRequest(entry, revision, predecessor)) !== row.request_json) return;
    const receipt = validateTemplateUploadReceipt(JSON.parse(row.receipt_json), request);
    if (receipt.server_revision !== row.accepted_server_revision) return;
    return validateAcceptedTemplateBaseline({ownerId: entry.userId, templateId: entry.templateId,
      localRevision: entry.revision, localRevisionId: entry.revisionId,
      serverRevision: receipt.server_revision, acceptedRevisionId: receipt.accepted_revision_id, source: "upload"});
  } catch {
    // Preserve malformed historical evidence verbatim. It is not a baseline.
    return undefined;
  }
}

export async function backfillAcceptedTemplateBaselines(db: SQLiteDatabase) {
  let cursor = 0;
  while (true) {
    const rows = await db.getAllAsync<ReceiptBackfillRow>(`SELECT queued.*, upload.request_json, upload.receipt_json,
      upload.accepted_server_revision FROM workout_template_outbox AS queued
      JOIN workout_template_uploads AS upload ON upload.mutation_id=queued.mutation_id
      JOIN workout_templates AS template ON template.user_id=queued.user_id AND template.id=queued.template_id
        AND (template.revision>queued.revision OR (template.revision=queued.revision AND template.revision_id=queued.revision_id))
      WHERE queued.id>? AND queued.state='acknowledged' AND upload.receipt_json IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM workout_templates AS other WHERE other.id=queued.template_id COLLATE NOCASE AND other.user_id<>queued.user_id)
      ORDER BY queued.id LIMIT 16`, [cursor]);
    if (!rows.length) return;
    for (const row of rows) {
      cursor = row.id;
      const baseline = baselineFromReceipt(row);
      if (baseline) await upsertBaseline(db, baseline);
    }
  }
}
