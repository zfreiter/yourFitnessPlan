import * as SQLite from "expo-sqlite";
import { SCHEMA_STATEMENTS } from "@/services/schema";
import { initializeWorkoutTemplateSchema } from "./workoutTemplateSchema";

const DATABASE_NAME = "workout.db";

let db: SQLite.SQLiteDatabase | null = null;
let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export const getDB = async (): Promise<SQLite.SQLiteDatabase> => {
  if (db) return db;

  if (!dbPromise) {
    dbPromise = (async () => {
      console.log("Opening database...");

      const instance = await SQLite.openDatabaseAsync(DATABASE_NAME);
      try {

        await instance.execAsync("PRAGMA journal_mode = WAL;");
        await instance.execAsync("PRAGMA busy_timeout = 5000;");

        for (const statement of SCHEMA_STATEMENTS) {
          await instance.execAsync(statement);
        }

        await instance.execAsync("PRAGMA foreign_keys = ON;");
        await initializeWorkoutTemplateSchema(instance);

        const result = await instance.getFirstAsync<{ foreign_keys: number }>(
          "PRAGMA foreign_keys;",
        );

        if (result?.foreign_keys !== 1) {
          console.warn("⚠️ Foreign keys are NOT enabled");
        } else {
          console.log("✅ Foreign keys enabled");
        }

        console.log("Database ready");
        db = instance;
        return db;
      } catch (error) {
        try { await instance.closeAsync(); } catch { /* Preserve the initialization failure. */ }
        throw error;
      }
    })().catch(error => {
      dbPromise = null; // An additive migration failure must be retryable.
      throw error;
    });
  }

  return dbPromise;
};

export const resetDBConnection = async () => {
  if (db) {
    await db.closeAsync();
    db = null;
    dbPromise = null;
  }
};

export const debugSchema = async () => {
  const db = await getDB();

  const fkResult = await db.getFirstAsync<{ foreign_keys: number }>(
    "PRAGMA foreign_keys;",
  );
  console.log("Foreign keys enabled:", fkResult?.foreign_keys === 1);

  const tables = await db.getAllAsync<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;`,
  );
  console.log(
    "Tables:",
    tables.map((t) => t.name),
  );

  const fkCheck = await db.getAllAsync(
    `PRAGMA foreign_key_list(workout_exercises);`,
  );
  console.log("workout_exercises FKs:", JSON.stringify(fkCheck, null, 2));

  const fkCheck2 = await db.getAllAsync(
    `PRAGMA foreign_key_list(exercise_sets);`,
  );
  console.log("exercise_sets FKs:", JSON.stringify(fkCheck2, null, 2));
};

const CURRENT_SCHEMA_VERSION = 1;
