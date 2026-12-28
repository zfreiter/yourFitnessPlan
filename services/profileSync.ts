import type { SupabaseClient } from "@supabase/supabase-js";
import type { SQLiteDatabase } from "expo-sqlite";
import type { ProfileInterface } from "@/types/interfaces/types";
import { getDB } from "./database";
import { withLocalTransaction } from "./localTransaction";

export const profileFields = ["full_name", "username", "avatar_url", "age", "current_weight", "current_height", "gender"] as const;
type Field = typeof profileFields[number];
export type ProfilePatch = Partial<Pick<ProfileInterface, Field>>;
export type ProfileGuard = (owner: string) => boolean;
export type ProfileStatus = "synced" | "unresolved" | "failed";
const columns = [...profileFields, "created_at", "updated_at"] as const;
const selection = ["id", ...columns].join(",");

export function checkProfileOwner(owner: string, current: ProfileGuard) {
  if (!owner || !current(owner)) throw new Error("Expired or mismatched profile session");
}

export function validatePatch(input: unknown): asserts input is ProfilePatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid profile patch");
  for (const [key, value] of Object.entries(input)) {
    if (!profileFields.some(field => field === key)) throw new Error("Unsupported profile field");
    if (value === null) continue;
    const numeric = typeof value === "number" && Number.isFinite(value);
    const valid = key === "age" ? numeric && Number.isInteger(value) && value >= 0 && value <= 120
      : key === "current_weight" ? numeric && value > 0 && value < 500
      : key === "current_height" ? numeric && value >= 0 && value <= 250
      : key === "gender" ? value === "male" || value === "female" || value === "other"
      : typeof value === "string";
    if (!valid) throw new Error("Invalid profile field: " + key);
  }
}

function validRemoteTimestamp(value: string) {
  const match = /^(\d{4})-(\d\d)-(\d\d)[T ]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:0\d|1[0-3]):?[0-5]\d|[+-]14:?00)$/.exec(value);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && day > 0 && day <= days[month - 1];
}

function validateRecord(owner: string, value: unknown, source: "remote" | "local"): ProfileInterface {
  if (!value || typeof value !== "object") throw new Error("Missing profile");
  const row = value as Record<string, unknown>;
  if (row.id !== owner || !["created_at", "updated_at"].every(key =>
    typeof row[key] === "string" && (validRemoteTimestamp(row[key]) ||
      (source === "local" && /^\d{4}-\d{2}-\d{2}/.test(row[key]) && Number.isFinite(Date.parse(row[key].replace(" ", "T"))))))) {
    throw new Error("Invalid profile identity or timestamps");
  }
  validatePatch(Object.fromEntries(profileFields.map(key => [key, row[key]])));
  return value as ProfileInterface;
}

export async function readProfile(db: SQLiteDatabase, owner: string) {
  const row = await db.getFirstAsync<ProfileInterface>("SELECT * FROM profiles WHERE id=?", [owner]);
  return row ? validateRecord(owner, row, "local") : null;
}

type Entry = { id: number; record_id: string; operation: string; data: string };

async function pending(db: SQLiteDatabase, owner: string) {
  const rows = await db.getAllAsync<Entry>(
    "SELECT id, record_id, operation, data FROM sync_queue WHERE user_id=? AND table_name='profiles' AND synced=0 ORDER BY id",
    [owner],
  );
  let patch: ProfilePatch = {};
  let lastUnknown: number | undefined;
  let fieldIds: Partial<Record<Field, number>> = {};
  const eligible: Entry[] = [];
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.data);
      if (row.record_id !== owner || row.operation !== "update" || payload?.version !== 1 ||
          Object.keys(payload).some(key => key !== "version" && key !== "patch")) {
        throw new Error("Unknown profile intent");
      }
      validatePatch(payload.patch);
      if (!Object.keys(payload.patch).length) throw new Error("Empty profile patch");
      eligible.push(row);
      for (const key of Object.keys(payload.patch) as Field[]) fieldIds[key] = row.id;
      Object.assign(patch, payload.patch);
    } catch {
      // Never replay edits across a later unknown intent. Keep the original
      // queue rows and protect the local record, even for sparse legacy data.
      lastUnknown = row.id;
      fieldIds = {};
      eligible.length = 0;
      patch = {};
    }
  }
  return { eligible, patch, lastUnknown, fieldIds };
}

// Called only inside the per-owner sync coordinator. No network operation
// holds a SQLite transaction open.
export async function reconcileProfile(client: SupabaseClient, owner: string, current: ProfileGuard) {
  const check = () => checkProfileOwner(owner, current);
  check();
  const snapshot = await pending(await getDB(), owner);
  check();
  const table = client.from("profiles");
  const { data, error } = snapshot.eligible.length
    ? await table.update(snapshot.patch).eq("id", owner).select(selection)
    : await table.select(selection).eq("id", owner);
  check();
  if (error) throw error;
  if (!Array.isArray(data) || data.length !== 1) throw new Error("Profile request unconfirmed");
  const remote = validateRecord(owner, data[0], "remote");
  if (profileFields.some(key => snapshot.patch[key] !== undefined && snapshot.patch[key] !== remote[key])) {
    throw new Error("Profile values not confirmed");
  }

  return withLocalTransaction(async db => {
    check();
    const local = await readProfile(db, owner);
    for (const entry of snapshot.eligible) {
      check();
      const result = await db.runAsync(
        "UPDATE sync_queue SET synced=1 WHERE id=? AND user_id=? AND record_id=? AND table_name='profiles' AND operation='update' AND synced=0 AND data=?",
        [entry.id, owner, owner, entry.data],
      );
      if (result.changes !== 1) throw new Error("Profile queue changed during upload");
    }
    const remaining = await pending(db, owner);
    // AUTOINCREMENT keeps this ordering valid after acknowledged rows are purged.
    // A later unknown entry restores protection until another confirmed edit.
    const merged = { ...remote };
    if (remaining.lastUnknown !== undefined) {
      const key = "profile-confirmed:v1:" + owner;
      const meta = await db.getFirstAsync<{ value: string }>("SELECT value FROM app_meta WHERE key=?", [key]);
      const confirmed: Partial<Record<Field, number>> = meta ? JSON.parse(meta.value) : {};
      if (snapshot.eligible.length) {
        check();
        Object.assign(confirmed, snapshot.fieldIds);
        const result = await db.runAsync("INSERT OR REPLACE INTO app_meta (key,value) VALUES (?,?)",
          [key, JSON.stringify(confirmed)]);
        if (result.changes !== 1) throw new Error("Profile confirmation not stored");
      }
      for (const field of profileFields) {
        const id = confirmed[field];
        if (local && !(id !== undefined && Number.isSafeInteger(id) && id > remaining.lastUnknown)) {
          Object.assign(merged, { [field]: local[field] });
        }
      }
    }
    Object.assign(merged, remaining.patch);
    check();
    if (!local || columns.some(key => merged[key] !== local[key])) {
      const result = await db.runAsync(
        `INSERT INTO profiles (${selection}) VALUES (?,${columns.map(() => "?").join(",")})
         ON CONFLICT(id) DO UPDATE SET ${columns.map(key => key + "=excluded." + key).join(",")}`,
        [owner, ...columns.map(key => merged[key]!)],
      );
      if (result.changes !== 1) throw new Error("Profile cache failed");
    }
    const saved = await readProfile(db, owner);
    if (!saved || columns.some(key => saved[key] !== merged[key])) throw new Error("Profile cache unconfirmed");
    check();
    return { profile: saved, status: remaining.lastUnknown !== undefined ? "unresolved" as const : "synced" as const };
  });
}
