import type {SQLiteDatabase} from "expo-sqlite";
import {randomUUID} from "expo-crypto";
import {withLocalTransaction} from "./localTransaction";
import type {RemoteWorkoutTemplate} from "@/types/interfaces/workoutTemplateBaseline";
import {
  assertTemplateIdentityAvailable, getAcceptedTemplateBaseline, storeAcceptedTemplateBaseline, storeRemoteTemplateConflict,
} from "./workoutTemplateBaselineRepository";
import {sameUuid} from "./workoutTemplateUploadEvidence";

type LocalTemplate = {id: string; revision: number; revision_id: string; deleted_at: string | null};
type RemoteVersion = {serverRevision: number; acceptedRevisionId: string};

function compareRemoteVersions(incoming: RemoteVersion, saved: RemoteVersion | null) {
  if (!saved) return 1;
  const sameRevision = incoming.serverRevision === saved.serverRevision;
  const sameIdentity = sameUuid(incoming.acceptedRevisionId, saved.acceptedRevisionId);
  if (sameRevision !== sameIdentity) throw new Error("Inconsistent remote workout template revision identity");
  return incoming.serverRevision - saved.serverRevision;
}

async function mergeRow(db: SQLiteDatabase, ownerId: string, remote: RemoteWorkoutTemplate) {
  if (remote.ownerId !== ownerId) throw new Error("Template download owner mismatch");
  const {templateId, name, description, content, createdAt, updatedAt, deletedAt, serverRevision, acceptedRevisionId} = remote;
  await assertTemplateIdentityAvailable(db, ownerId, templateId);
  const matching = await db.getAllAsync<LocalTemplate>(`SELECT id,revision,revision_id,deleted_at
    FROM workout_templates WHERE user_id=? AND id=? COLLATE NOCASE`, [ownerId, templateId]);
  const [local] = matching;
  if (matching.length > 1 || (local && local.id !== templateId)) throw new Error("Local workout template identity differs in case");

  if (local) {
    const baseline = await getAcceptedTemplateBaseline(db, ownerId, templateId);
    const conflict = await db.getFirstAsync<RemoteVersion>(`SELECT server_revision AS serverRevision,
      accepted_revision_id AS acceptedRevisionId FROM workout_template_remote_conflicts WHERE user_id=? AND template_id=?`, [ownerId, templateId]);
    const conflictUnresolved = conflict !== null && compareRemoteVersions(conflict, baseline) > 0;
    const relativeToBaseline = compareRemoteVersions(remote, baseline);
    const relativeToConflict = compareRemoteVersions(remote, conflict);
    if (relativeToBaseline <= 0 || relativeToConflict <= 0) return "unchanged";

    const pending = await db.getFirstAsync(`SELECT 1 FROM workout_template_outbox
      WHERE user_id=? AND template_id=? AND state<>'acknowledged' LIMIT 1`, [ownerId, templateId]);
    const reason = pending ? "unresolved_local_mutations"
      : local.deleted_at !== null && deletedAt === null ? "tombstone_conflict"
      : conflictUnresolved || baseline?.localRevision !== local.revision || baseline.localRevisionId !== local.revision_id
        ? "revision_mismatch" : undefined;
    if (reason) {
      if (!await storeRemoteTemplateConflict(db, ownerId, {...remote, reason})) throw new Error("Remote template conflict could not be saved");
      return "conflicted";
    }
  }

  // Local revision numbers remain monotonic and local revision identities stay independent of server identities.
  const revision = local ? local.revision + 1 : 1;
  if (!Number.isSafeInteger(revision)) throw new Error("Local workout template revision exhausted");
  const revisionId = randomUUID();
  const values = [name, description, content.workoutType, content.version, JSON.stringify(content),
    revision, revisionId, serverRevision, createdAt, updatedAt, deletedAt];
  const write = local ? await db.runAsync(`UPDATE workout_templates SET name=?,description=?,workout_type=?,
      payload_version=?,content_json=?,revision=?,revision_id=?,server_revision=?,created_at=?,updated_at=?,deleted_at=?
      WHERE user_id=? AND id=? AND revision=? AND revision_id=?`, [...values, ownerId, templateId, local.revision, local.revision_id])
    : await db.runAsync(`INSERT INTO workout_templates (name,description,workout_type,payload_version,
      content_json,revision,revision_id,server_revision,created_at,updated_at,deleted_at,user_id,id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [...values, ownerId, templateId]);
  if (write.changes !== 1) throw new Error("Remote workout template could not be saved");
  await storeAcceptedTemplateBaseline(db, {ownerId, templateId, localRevision: revision, localRevisionId: revisionId,
    serverRevision, acceptedRevisionId, source: "pull"});
  return "imported";
}

/** All local decisions and writes use the same exclusive page transaction. */
export function mergeWorkoutTemplatePage(ownerId: string, rows: readonly RemoteWorkoutTemplate[], assertCurrent: () => void) {
  return withLocalTransaction(async db => {
    assertCurrent();
    if (!await db.getFirstAsync("SELECT 1 FROM profiles WHERE id=?", [ownerId])) throw new Error("Template download owner has no local profile");
    const result = {imported: 0, conflicted: 0, unchanged: 0};
    for (const row of rows) {
      assertCurrent();
      result[await mergeRow(db, ownerId, row)]++;
    }
    assertCurrent();
    return result;
  });
}
