import * as Crypto from "expo-crypto";
import type { TrainingMax } from "@/types/interfaces/types";
import { getDB } from "./database";
import { withLocalTransaction } from "./localTransaction";
import { currentMaxes, maxColumns, sameMax, validMax } from "./trainingMaxValues";

export const maxLiftService = {
  async insertMaxLifts(owner: string, values: Record<string, unknown>, changes: Record<string, boolean>,
    current: (id: string) => boolean) {
    const check = () => {
      if (!owner || !current(owner)) throw new Error("Expired training max session");
    };
    try {
      check();
      const records = Object.keys(changes).filter(key => changes[key]).map(exercise_name => {
        const tested_date = values[exercise_name.replace(/_1rm$/, "_tested_date")];
        const row = { id: Crypto.randomUUID(), user_id: owner, exercise_name,
          one_rep_max: values[exercise_name], tested_date, created_at: new Date().toISOString() };
        if (!tested_date || !validMax(row, owner)) throw new Error("Invalid training max");
        return row;
      });
      if (!records.length) return { success: true };
      await withLocalTransaction(async db => {
        for (const row of records) {
          check();
          const saved = await db.runAsync(`INSERT INTO training_max_history (${maxColumns}) VALUES (?,?,?,?,?,?)`,
            [row.id, owner, row.exercise_name, row.one_rep_max, row.tested_date, row.created_at]);
          if (saved.changes !== 1) throw new Error("Training max not saved");
          check();
          const payload = JSON.stringify(row);
          const queued = await db.runAsync(
            "INSERT INTO sync_queue (user_id,table_name,record_id,operation,data,synced) VALUES (?,'training_max_history',?,'insert',?,0)",
            [owner, row.id, payload]);
          if (queued.changes !== 1) throw new Error("Training max not queued");
          const confirmed = await db.getFirstAsync<TrainingMax>(
            `SELECT h.* FROM training_max_history h JOIN sync_queue q ON q.record_id=h.id AND q.user_id=h.user_id
             WHERE h.id=? AND h.user_id=? AND q.id=? AND q.table_name='training_max_history'
               AND q.operation='insert' AND q.data=? AND q.synced=0`,
            [row.id, owner, queued.lastInsertRowId, payload]);
          if (!validMax(confirmed, owner) || !sameMax(confirmed, row)) throw new Error("Training max not confirmed");
          check();
        }
      });
      return { success: true };
    } catch {
      return { success: false };
    }
  },

  async getCurrentMaxLifts(owner: string) {
    const db = await getDB();
    return currentMaxes(await db.getAllAsync<TrainingMax>(
      `SELECT ${maxColumns} FROM training_max_history WHERE user_id=?`, [owner]), owner);
  },
};
