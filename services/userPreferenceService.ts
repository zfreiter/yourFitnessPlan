import type { SQLiteDatabase } from "expo-sqlite";
import type { UserPreferencesUpdate } from "@/types/interfaces/types";
import { getDB } from "./database";
import { withLocalTransaction } from "./localTransaction";
import { normalizePreferences, preferenceFields, preferencePatch, sqliteValue } from "./preferenceValues";
import { syncService } from "./syncService";

async function read(db: SQLiteDatabase, owner: string) {
  const row = await db.getFirstAsync<Record<string, unknown>>(
    "SELECT * FROM user_preferences WHERE user_id = ?", [owner],
  );
  return row ? normalizePreferences(owner, row) : null;
}

async function persisted(db: SQLiteDatabase, owner: string) {
  const saved = await read(db, owner);
  if (!saved) throw new Error("Missing local preferences");
  return saved;
}

export const userPreferenceService = {
  async getUserPreferences(owner: string) {
    return read(await getDB(), owner);
  },

  async cacheUserPreferences(
    owner: string,
    remote: Record<string, unknown> | null,
    isCurrent: () => boolean,
  ) {
    const initial = normalizePreferences(owner, remote ?? { user_id: owner });
    return withLocalTransaction(async db => {
      if (!isCurrent()) throw new Error("Expired preference session");
      const existing = await read(db, owner);
      if (existing) return existing;
      if (!await db.getFirstAsync("SELECT id FROM profiles WHERE id = ?", [owner])) {
        throw new Error("Missing local profile");
      }

      // Older saves could enqueue an update even when no local row existed.
      const pending = await db.getAllAsync<{ data: string }>(
        `SELECT data FROM sync_queue WHERE user_id = ? AND record_id = ?
         AND table_name = 'user_preferences' AND operation = 'update'
         AND synced = 0 ORDER BY id`, [owner, owner],
      );
      for (const item of pending) {
        const payload = JSON.parse(item.data);
        if (payload.user_id !== owner) throw new Error("Pending preference owner mismatch");
        for (const key of preferenceFields) {
          if (payload[key] != null) Object.assign(initial, { [key]: payload[key] });
        }
      }
      const record = normalizePreferences(owner, { ...initial });
      const columns = ["user_id", ...preferenceFields, "created_at", "updated_at"];
      await db.runAsync(
        `INSERT INTO user_preferences (${columns.join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})
         ON CONFLICT(user_id) DO NOTHING`,
        [owner, ...preferenceFields.map(key => sqliteValue(record[key])), record.created_at, record.updated_at],
      );
      const saved = await persisted(db, owner);
      if (!isCurrent()) throw new Error("Expired preference session");
      return saved;
    });
  },

  async updateUserPreferences(
    owner: string,
    input: UserPreferencesUpdate,
    isCurrent: () => boolean,
  ) {
    const patch = preferencePatch(owner, input);
    return withLocalTransaction(async db => {
      if (!isCurrent()) throw new Error("Expired preference session");
      const current = await persisted(db, owner);
      const changed = preferenceFields.filter(key =>
        patch[key] !== undefined && patch[key] !== current[key],
      );
      if (!changed.length) return current;
      const updated = new Date().toISOString();
      const result = await db.runAsync(
        `UPDATE user_preferences SET ${changed.map(key => key + " = ?").join(", ")},
         updated_at = ? WHERE user_id = ?`,
        [...changed.map(key => sqliteValue(patch[key]!)), updated, owner],
      );
      if (result.changes !== 1) throw new Error("Preference update affected no row");
      const saved = await persisted(db, owner);
      await syncService.addToSyncQueueInTransaction(db, owner, "user_preferences", owner, "update", {
        user_id: owner,
        ...Object.fromEntries(changed.map(key => [key, saved[key]])),
      });
      // The shared queue helper returns void. Detect a silently ignored insert.
      const queued = await db.getFirstAsync<{ count: number }>("SELECT changes() AS count", []);
      if (queued?.count !== 1) throw new Error("Preference queue insert failed");
      if (!isCurrent()) throw new Error("Expired preference session");
      return saved;
    });
  },
};
