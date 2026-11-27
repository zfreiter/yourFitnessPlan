import {createRequire} from "module";
import * as SQLite from "expo-sqlite";
import {SCHEMA_STATEMENTS} from "../schema";

jest.mock("expo-sqlite", () => ({openDatabaseAsync: jest.fn()}));
const {DatabaseSync} = createRequire(__filename)("node:sqlite");
let native: any, connection: any, database: typeof import("../database");
beforeEach(() => {
  native = new DatabaseSync(":memory:");
  SCHEMA_STATEMENTS.forEach(sql => native.exec(sql));
  native.exec("INSERT INTO profiles(id) VALUES ('existing-owner'); INSERT INTO app_meta(key,value) VALUES ('existing-key','preserved');");
  connection = {
    execAsync: jest.fn(async (sql: string) => native.exec(sql)),
    runAsync: async (sql: string, args: any[] = []) => native.prepare(sql).run(...args),
    getFirstAsync: async (sql: string, args: any[] = []) => native.prepare(sql).get(...args) ?? null,
    closeAsync: jest.fn(async () => {}),
    withExclusiveTransactionAsync: async (task: any) => {
      native.exec("BEGIN EXCLUSIVE");
      try { await task(connection); native.exec("COMMIT"); }
      catch (error) { native.exec("ROLLBACK"); throw error; }
    },
  };
  jest.mocked(SQLite.openDatabaseAsync).mockReset().mockResolvedValue(connection);
  jest.isolateModules(() => { database = require("../database"); });
});
afterEach(() => native.close());

it("initializes templates through production getDB and shares a concurrent open", async () => {
  const [first, second] = await Promise.all([database.getDB(), database.getDB()]);
  expect(first).toBe(second);
  expect(SQLite.openDatabaseAsync).toHaveBeenCalledTimes(1);
  expect(native.prepare("SELECT value FROM app_meta WHERE key='workout-template-schema-version'").get().value).toBe("3");
  expect(native.prepare("SELECT value FROM app_meta WHERE key='existing-key'").get().value).toBe("preserved");
  expect(native.prepare("SELECT id FROM profiles").get().id).toBe("existing-owner");
  expect(native.prepare("SELECT name FROM sqlite_master WHERE name='workout_template_outbox'").get()).toBeTruthy();
  expect(native.prepare("SELECT name FROM sqlite_master WHERE name='workout_template_uploads'").get()).toBeTruthy();
  expect(native.prepare("SELECT name FROM sqlite_master WHERE name='workout_template_baselines'").get()).toBeTruthy();
});

it("closes a failed initialization handle and allows a fresh open to retry the rolled-back migration", async () => {
  const execute = connection.execAsync.getMockImplementation();
  let fail = true;
  connection.execAsync.mockImplementation(async (sql: string) => {
    if (fail && sql.includes("CREATE TABLE IF NOT EXISTS workout_template_outbox")) { fail = false; throw new Error("Injected startup failure"); }
    return execute(sql);
  });
  await expect(database.getDB()).rejects.toThrow("Injected startup failure");
  expect(connection.closeAsync).toHaveBeenCalledTimes(1);
  expect(native.prepare("SELECT name FROM sqlite_master WHERE name='workout_templates'").get()).toBeUndefined();
  await expect(database.getDB()).resolves.toBe(connection);
  expect(SQLite.openDatabaseAsync).toHaveBeenCalledTimes(2);
  expect(native.prepare("SELECT value FROM app_meta WHERE key='existing-key'").get().value).toBe("preserved");
});
