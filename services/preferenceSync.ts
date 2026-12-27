import type { SupabaseClient } from "@supabase/supabase-js";
import type { SQLiteDatabase } from "expo-sqlite";
import type { UserPreferences } from "@/types/interfaces/types";
import { getDB } from "./database";
import { withLocalTransaction } from "./localTransaction";
import { normalizePreferences, preferenceDefaults, preferenceFields, preferencePatch, sqliteValue } from "./preferenceValues";

type Entry = { id: number; record_id: string; operation: string; data: string };
type Patch = ReturnType<typeof preferencePatch>;
type Check = () => void;
export type PreferenceStatus = "synced" | "unresolved" | "failed";
const remoteColumns = ["user_id", ...preferenceFields, "created_at", "updated_at"];

export async function pendingPreferences(db: SQLiteDatabase, owner: string) {
  const rows = await db.getAllAsync<Entry>(
    "SELECT id,record_id,operation,data FROM sync_queue WHERE user_id=? AND table_name='user_preferences' AND synced=0 ORDER BY id",
    [owner],
  );
  const eligible: Entry[] = [];
  const recovery: Patch = {};
  let patch: Patch = {};
  let unresolved = false;
  for (const row of rows) {
    try {
      if (row.operation !== "update" || row.record_id !== owner) throw new Error("Unexpected preference operation");
      const { version, ...input } = JSON.parse(row.data);
      if (version !== undefined && version !== 1) throw new Error("Unknown preference version");
      const fields = preferencePatch(owner, input);
      if (!Object.keys(fields).length) throw new Error("Empty preference patch");
      // Unversioned values can restore a missing local row, but cannot prove edit intent.
      Object.assign(recovery, fields);
      if (version !== 1) throw new Error("Unversioned preference payload");
      eligible.push(row);
      Object.assign(patch, fields);
    } catch {
      // Never replay older edits across an unknown later intent. New edits
      // after this boundary can still be uploaded and acknowledged separately.
      unresolved = true;
      eligible.length = 0;
      patch = {};
    }
  }
  return { eligible, patch, unresolved, recovery };
}

function validated(owner: string, value: unknown, expected: Patch) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid preference row");
  const row = value as Record<string, unknown>;
  if (row.user_id !== owner || typeof row.created_at !== "string" ||
      typeof row.updated_at !== "string" || !Number.isFinite(Date.parse(row.created_at)) ||
      !Number.isFinite(Date.parse(row.updated_at))) throw new Error("Invalid preference identity or timestamps");
  if (Object.keys(row).some(key => !remoteColumns.includes(key))) throw new Error("Unknown preference field");
  for (const key of preferenceFields) {
    if (row[key] == null || typeof row[key] !== typeof preferenceDefaults[key] ||
        (expected[key] !== undefined && row[key] !== expected[key])) {
      throw new Error("Invalid or unconfirmed preference: " + key);
    }
  }
  return normalizePreferences(owner, row);
}

async function remoteRecord(client: SupabaseClient, owner: string, patch: Patch, check: Check) {
  const writing = Object.keys(patch).length > 0;
  async function request(mode: "read" | "update" | "initialize") {
    check();
    const table = client.from("user_preferences");
    const columns = remoteColumns.join(",");
    const result = mode === "read" ? await table.select(columns).eq("user_id", owner)
      : mode === "update" ? await table.update(patch).eq("user_id", owner).select(columns)
      : await table.upsert({ user_id: owner, ...preferenceDefaults, ...patch },
        { onConflict: "user_id", ignoreDuplicates: true }).select(columns);
    check();
    if (result.error) throw result.error;
    if (!Array.isArray(result.data) || result.data.length > 1) throw new Error("Unexpected preference response");
    return result.data.length ? validated(owner, result.data[0], mode === "read" ? {} : patch) : null;
  }

  const first = await request(writing ? "update" : "read");
  if (first) return first;
  // A zero-row UPDATE alone does not establish absence. Verify the active
  // identity and owner visibility under the deployed owner-only SELECT policy.
  const auth = await client.auth.getUser();
  check();
  if (auth.error || auth.data.user?.id !== owner) throw new Error("Unconfirmed preference owner");
  if (writing && await request("read")) throw new Error("Preference update affected no row");
  const inserted = await request("initialize");
  if (inserted) return inserted;
  const existing = await request("read");
  if (!existing) throw new Error("Preference initialization unconfirmed");
  if (!writing) return existing;
  const updated = await request("update");
  if (!updated) throw new Error("Concurrent preference update unconfirmed");
  return updated;
}

export async function reconcilePreferences(client: SupabaseClient, owner: string, check: Check): Promise<PreferenceStatus> {
  const snapshot = await pendingPreferences(await getDB(), owner);
  const remote = await remoteRecord(client, owner, snapshot.patch, check);
  return withLocalTransaction(async db => {
    check();
    const row = await db.getFirstAsync<Record<string, unknown>>("SELECT * FROM user_preferences WHERE user_id=?", [owner]);
    const local = row && normalizePreferences(owner, row);
    // Conditional acknowledgments and the merge share one exclusive transaction.
    for (const entry of snapshot.eligible) {
      const result = await db.runAsync(
        "UPDATE sync_queue SET synced=1 WHERE id=? AND user_id=? AND record_id=? AND table_name='user_preferences' AND operation='update' AND synced=0 AND data=?",
        [entry.id, owner, owner, entry.data],
      );
      if (result.changes !== 1) throw new Error("Preference queue changed during upload");
    }
    const remaining = await pendingPreferences(db, owner);
    const merged: UserPreferences = { ...remote };
    if (remaining.unresolved) {
      // Only the local row is trustworthy for ambiguous historical snapshots.
      if (local) Object.assign(merged, local);
      else Object.assign(merged, remaining.recovery, snapshot.patch);
    }
    Object.assign(merged, remaining.patch);
    const columns = [...preferenceFields, "created_at", "updated_at"] as const;
    if (!local || columns.some(key => local[key] !== merged[key])) {
      const result = await db.runAsync(
        `INSERT INTO user_preferences (user_id,${columns.join(",")})
         VALUES (?,${columns.map(() => "?").join(",")})
         ON CONFLICT(user_id) DO UPDATE SET ${columns.map(key => key + "=excluded." + key).join(",")}`,
        [owner, ...columns.map(key => sqliteValue(merged[key]))],
      );
      if (result.changes !== 1) throw new Error("Preference merge failed");
    }
    check();
    return remaining.unresolved ? "unresolved" : "synced";
  });
}
