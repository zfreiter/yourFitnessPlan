import { getDB } from "./database";
import { withLocalTransaction } from "./localTransaction";
import {
  checkProfileOwner, profileFields, readProfile, validatePatch,
  type ProfileGuard, type ProfilePatch,
} from "./profileSync";

export const profileService = {
  async getProfile(owner: string, current: ProfileGuard) {
    checkProfileOwner(owner, current);
    const profile = await readProfile(await getDB(), owner);
    checkProfileOwner(owner, current);
    return profile;
  },

  async updateProfile(owner: string, input: ProfilePatch, current: ProfileGuard) {
    const check = () => checkProfileOwner(owner, current);
    check();
    validatePatch(input);
    const values = { ...input };
    return withLocalTransaction(async db => {
      check();
      const before = await readProfile(db, owner);
      if (!before) throw new Error("Missing local profile");
      const changed = profileFields.filter(key => values[key] !== undefined && values[key] !== before[key]);
      check();
      if (!changed.length) return before;
      const result = await db.runAsync(
        `UPDATE profiles SET ${changed.map(key => key + "=?").join(",")} WHERE id=?`,
        [...changed.map(key => values[key]!), owner],
      );
      if (result.changes !== 1) throw new Error("Profile update affected no row");
      const saved = await readProfile(db, owner);
      if (!saved || changed.some(key => saved[key] !== values[key])) throw new Error("Profile save unconfirmed");
      const patch = Object.fromEntries(changed.map(key => [key, saved[key]]));
      const payload = JSON.stringify({ version: 1, patch });
      check();
      const queued = await db.runAsync(
        "INSERT INTO sync_queue (user_id, table_name, record_id, operation, data, synced) VALUES (?, 'profiles', ?, 'update', ?, 0)",
        [owner, owner, payload],
      );
      if (queued.changes !== 1 || !await db.getFirstAsync(
        "SELECT id FROM sync_queue WHERE id=? AND user_id=? AND record_id=? AND table_name='profiles' AND operation='update' AND data=? AND synced=0",
        [queued.lastInsertRowId, owner, owner, payload],
      )) throw new Error("Profile queue insert failed");
      check();
      return saved;
    });
  },
};
