import type { SupabaseClient } from "@supabase/supabase-js";
import type { SQLiteDatabase } from "expo-sqlite";
import type { TrainingMax } from "@/types/interfaces/types";
import { getDB } from "./database";
import { withLocalTransaction } from "./localTransaction";
import { maxColumns, sameMax, validMax } from "./trainingMaxValues";

export type MaxStatus = "synced" | "unresolved" | "failed";
type Entry = { id: number; record_id: string; operation: string; data: string };
const table = "training_max_history";
const batchSize = 500;

function pending(db: SQLiteDatabase, owner: string) {
  return db.getAllAsync<Entry>(
    "SELECT id,record_id,operation,data FROM sync_queue WHERE user_id=? AND table_name=? AND synced=0 ORDER BY id",
    [owner, table]);
}

function local(db: SQLiteDatabase, id: string) {
  return db.getFirstAsync<TrainingMax>(`SELECT ${maxColumns} FROM training_max_history WHERE id=?`, [id]);
}

async function history(client: SupabaseClient, owner: string, check: () => void) {
  const rows = new Map<string, TrainingMax>();
  let total: number | undefined;
  let last = "";
  do {
    check();
    const { data, error, count } = await client.from(table).select(maxColumns, { count: "exact" })
      .eq("user_id", owner).order("id").range(rows.size, rows.size + batchSize - 1);
    check();
    if (error || !Array.isArray(data) || count === null || !Number.isSafeInteger(count) ||
        (total !== undefined && count !== total) || rows.size + data.length > count ||
        (!data.length && rows.size < count)) throw new Error("Incomplete training history");
    total = count;
    for (const row of data) {
      if (!validMax(row, owner) || row.id <= last) throw new Error("Invalid training history");
      last = row.id;
      rows.set(row.id, row);
    }
  } while (rows.size < total);
  return rows;
}

// The history read is also the receipt for duplicate, partial and ambiguous inserts.
export async function reconcileMaxes(client: SupabaseClient, owner: string, check: () => void): Promise<MaxStatus> {
  check();
  const db = await getDB();
  const eligible = new Map<number, { entry: Entry; row: TrainingMax }>();
  const uploads = new Map<string, TrainingMax>();
  for (const entry of await pending(db, owner)) {
    if (entry.operation !== "insert") continue;
    let row: unknown;
    try { row = JSON.parse(entry.data); } catch { continue; }
    if (!validMax(row, owner) || row.id !== entry.record_id || Object.keys(row).length !== 6) continue;
    const stored = await local(db, row.id);
    if (!validMax(stored, owner) || !sameMax(stored, row)) continue;
    eligible.set(entry.id, { entry, row });
    uploads.set(row.id, row);
  }
  const records = [...uploads.values()];
  for (let start = 0; start < records.length; start += batchSize) {
    check();
    try {
      const { error } = await client.from(table).upsert(records.slice(start, start + batchSize),
        { onConflict: "id", ignoreDuplicates: true });
      if (error) break;
    } catch {
      break;
    }
  }
  const remote = await history(client, owner, check);
  return withLocalTransaction(async tx => {
    check();
    const remaining = await pending(tx, owner);
    const protectedIds = new Set(remaining.map(entry => entry.record_id));
    let unresolved = false;
    for (const entry of remaining) {
      const sent = eligible.get(entry.id);
      const found = remote.get(entry.record_id);
      const stored = await local(tx, entry.record_id);
      if (!sent || entry.operation !== "insert" || entry.data !== sent.entry.data ||
          entry.record_id !== sent.entry.record_id || !found || !sameMax(sent.row, found) ||
          !validMax(stored, owner) || !sameMax(stored, found)) {
        unresolved = true;
        continue;
      }
      check();
      const result = await tx.runAsync(
        "UPDATE sync_queue SET synced=1 WHERE id=? AND user_id=? AND table_name=? AND record_id=? AND operation='insert' AND data=? AND synced=0",
        [entry.id, owner, table, entry.record_id, entry.data]);
      if (result.changes !== 1) throw new Error("Training queue changed");
    }
    for (const row of remote.values()) {
      const existing = await local(tx, row.id);
      if (existing) {
        if (!validMax(existing, owner) || !sameMax(existing, row)) unresolved = true;
      } else if (protectedIds.has(row.id)) {
        unresolved = true;
      } else {
        check();
        const result = await tx.runAsync(`INSERT INTO training_max_history (${maxColumns}) VALUES (?,?,?,?,?,?)`,
          [row.id, owner, row.exercise_name, row.one_rep_max, row.tested_date, row.created_at]);
        const saved = await local(tx, row.id);
        if (result.changes !== 1 || !validMax(saved, owner) || !sameMax(saved, row)) {
          throw new Error("Training history not cached");
        }
      }
    }
    check();
    return unresolved ? "unresolved" as const : "synced" as const;
  });
}
