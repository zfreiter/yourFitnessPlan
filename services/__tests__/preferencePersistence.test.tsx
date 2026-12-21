import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createRequire } from "module";
import { UserPreferenceProvider, useUserPreference } from "@/context/userPreferenceContext";
import { getDB } from "../database";
import { WORKOUT_TEMPLATE_SCHEMA_STATEMENTS } from "../workoutTemplateSchema";
import { SCHEMA_STATEMENTS } from "../schema";
import { profileService } from "../profileService";
import { preferenceDefaults } from "../preferenceValues";
import { userPreferenceService as service } from "../userPreferenceService";

const mockAuth = { user: { id: "a" }, sessionKey: 1, isLoading: false };
const mockRemote = jest.fn();
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/SyncContext", () => ({ useSync: () => ({ isProfileSet: true }) }));
jest.mock("@/lib/supabaseClient", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mockRemote }) }) }) },
}));
jest.mock("@react-native-community/netinfo", () => ({}));
jest.mock("../database", () => ({ getDB: jest.fn() }));
jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));

const { DatabaseSync } = createRequire(__filename)("node:sqlite");
let sqlite: any;
const current = () => true;
const cache = (row: Record<string, unknown> | null = null) =>
  service.cacheUserPreferences("a", row, current);
const save = (patch: object) =>
  service.updateUserPreferences("a", { user_id: "a", ...patch }, current);
const queue = () => sqlite.prepare("SELECT * FROM sync_queue ORDER BY id").all();
const choices = {
  theme: "dark", unit_system: "metric", set_progression_style: "custom",
  rm_formula: "lombardi", weight_rounding: "none", default_workout_visibility: "shareable",
  who_can_send_workouts: "friends", allow_friend_requests: true, allow_analytics: true,
  notifications_enabled: true, email_product_updates: true, email_tips: true,
};
const remote = { user_id: "a", ...choices, created_at: "2020-01-01", updated_at: "2021-01-01" };
let context: ReturnType<typeof useUserPreference>;
function Probe() { context = useUserPreference(); return null; }
let tree: TestRenderer.ReactTestRenderer | undefined;
const view = () => <UserPreferenceProvider><Probe /></UserPreferenceProvider>;
async function mount() {
  await act(async () => { tree = TestRenderer.create(view() as any); });
}

beforeEach(() => {
  mockAuth.user.id = "a";
  mockRemote.mockReset().mockResolvedValue({ data: null, error: null });
  sqlite = new DatabaseSync(":memory:");
  SCHEMA_STATEMENTS.forEach(sql => sqlite.exec(sql));
  sqlite.exec("PRAGMA foreign_keys=ON; INSERT INTO profiles(id) VALUES ('a'), ('b')");
  const db: any = {
    getFirstAsync: async (sql: string, args: any[]) => sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, args: any[]) => sqlite.prepare(sql).all(...args),
    runAsync: async (sql: string, args: any[]) => sqlite.prepare(sql).run(...args),
    withExclusiveTransactionAsync: async (task: any) => {
      sqlite.exec("BEGIN");
      try { await task(db); sqlite.exec("COMMIT"); }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  jest.mocked(getDB).mockResolvedValue(db);
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  jest.restoreAllMocks();
  sqlite.close();
});

it("caches all remote fields once, preserves metadata and never queues reads", async () => {
  expect(await service.getUserPreferences("a")).toBeNull();
  mockRemote.mockResolvedValue({ data: remote });
  await mount();
  expect(context.userPreferences).toEqual(remote);
  expect(await cache()).toEqual(remote);
  expect(await service.getUserPreferences("b")).toBeNull();
  expect(queue()).toEqual([]);
});

it.each(["absent", "offline", "server"])("initializes canonical defaults when %s", async reason => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  if (reason === "offline") mockRemote.mockRejectedValue(new Error("offline"));
  if (reason === "server") mockRemote.mockResolvedValue({ error: { code: "500" } });
  await mount();
  expect(warn.mock.calls.some(([message]) => String(message).includes("Remote preferences"))).toBe(reason !== "absent");
  expect(context.userPreferences).toMatchObject({ ...preferenceDefaults, user_id: "a" });
  expect(await service.getUserPreferences("a")).toEqual(context.userPreferences);
  expect(queue()).toEqual([]);
});

it("uses local values including false without requesting remote data", async () => {
  sqlite.exec("INSERT INTO user_preferences(user_id,theme,rm_formula) VALUES ('a','dark',NULL)");
  await mount();
  expect(context.userPreferences).toMatchObject({ ...preferenceDefaults, theme: "dark" });
  expect(mockRemote).not.toHaveBeenCalled();
});

it("preserves pending edits across stale cache attempts and missing-row recovery", async () => {
  await cache(remote);
  const saved = await save({ email_tips: false });
  expect(await cache(remote)).toEqual(saved);
  sqlite.exec("DELETE FROM user_preferences");
  expect(await cache(remote)).toMatchObject({ ...remote, email_tips: false });
  expect(queue()).toHaveLength(1);
});

it("rejects missing parents, stale sessions and mismatched owners", async () => {
  await expect(cache({ user_id: "b" })).rejects.toThrow(/owner/);
  await expect(service.cacheUserPreferences("a", remote, () => false)).rejects.toThrow(/session/);
  sqlite.exec("DELETE FROM profiles WHERE id='a'");
  await expect(cache()).rejects.toThrow(/profile/);
  expect(await service.getUserPreferences("a")).toBeNull();
});

it("does not publish an unsuccessful cache or claim a missing-row save succeeded", async () => {
  sqlite.exec("CREATE TRIGGER fail BEFORE INSERT ON user_preferences BEGIN SELECT RAISE(ABORT,'failed'); END");
  await mount();
  expect(context.userPreferences).toBeNull();
  expect(context.isLoading).toBe(false);
  expect(await context.updateUserPreferences({ user_id: "a", theme: "dark" })).toBe("failed");
  expect(queue()).toEqual([]);
});

it("persists full and partial updates and queues only changed booleans with the owner", async () => {
  const original = await cache();
  expect(await save(choices)).toMatchObject(choices);
  const saved = await save({ email_tips: false, theme: "dark" });
  expect(saved).toMatchObject({ ...choices, email_tips: false, created_at: original.created_at });
  expect(await save({ email_tips: false })).toEqual(saved);
  expect(queue()).toHaveLength(2);
  expect(queue()[1]).toMatchObject({ user_id: "a", record_id: "a", operation: "update", table_name: "user_preferences", synced: 0 });
  expect(JSON.parse(queue()[1].data)).toEqual({ user_id: "a", email_tips: false });
  expect(sqlite.prepare("SELECT email_tips,allow_analytics FROM user_preferences").get()).toEqual({ email_tips: 0, allow_analytics: 1 });
});

it.each([{ user_id: "b" }, { theme: "system" }, { allow_analytics: "0" }, { weight_rounding: 5 },
  { created_at: "x" }, { email_tips: null }, { "theme = NULL": true }])("rejects invalid patches %j", async patch => {
  await cache(remote);
  await expect(save(patch)).rejects.toThrow();
  expect(await service.getUserPreferences("a")).toEqual(remote);
  expect(queue()).toEqual([]);
});

it("reports invalid stored representations without replacing them", async () => {
  await expect(cache({ ...remote, email_tips: 2 })).rejects.toThrow(/email_tips/);
  await expect(cache({ ...remote, theme: "system" })).rejects.toThrow(/theme/);
  expect(await service.getUserPreferences("a")).toBeNull();
});

it.each(["BEFORE UPDATE ON user_preferences BEGIN SELECT RAISE(IGNORE)",
  "BEFORE INSERT ON sync_queue BEGIN SELECT RAISE(IGNORE)",
  "BEFORE INSERT ON sync_queue BEGIN SELECT RAISE(ABORT,'queue failed')",
  "AFTER UPDATE ON user_preferences BEGIN DELETE FROM user_preferences"])("rolls back %s", async trigger => {
  await cache(remote);
  await mount();
  sqlite.exec("CREATE TRIGGER fail " + trigger + "; END");
  expect(await context.updateUserPreferences({ user_id: "a", theme: "light" })).toBe("failed");
  expect(context.userPreferences).toEqual(remote);
  expect(await service.getUserPreferences("a")).toEqual(remote);
  expect(queue()).toEqual([]);
});

it("publishes the complete committed record and ignores a late hydration", async () => {
  let resolve!: (value: any) => void;
  mockRemote.mockReturnValue(new Promise(done => { resolve = done; }));
  await mount();
  await cache(remote);
  await act(async () => {
    expect(await context.updateUserPreferences({ user_id: "a", theme: "light" })).toBe("saved");
  });
  const saved = await service.getUserPreferences("a");
  expect(saved?.updated_at).not.toBe(remote.updated_at);
  expect(saved?.created_at).toBe(remote.created_at);
  await act(async () => { resolve({ data: remote }); });
  expect(context.userPreferences).toEqual(saved);
  expect(queue()).toHaveLength(1);
});

it("discards a delayed remote response after switching accounts", async () => {
  let resolve!: (value: any) => void;
  mockRemote.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await mount();
  mockAuth.user.id = "b";
  mockAuth.sessionKey++;
  await act(async () => { tree!.update(view() as any); });
  await act(async () => { resolve({ data: remote }); });
  expect(context.userPreferences?.user_id).toBe("b");
  expect(await service.getUserPreferences("a")).toBeNull();
});

it("characterizes destructive profile REPLACE cascades with foreign keys enabled", async () => {
  WORKOUT_TEMPLATE_SCHEMA_STATEMENTS.forEach(sql => sqlite.exec(sql));
  await cache(remote);
  sqlite.exec(`
    INSERT INTO training_max_history VALUES ('m','a','Squat',100,NULL,NULL);
    INSERT INTO weight_history VALUES ('h','a',150,'2026-01-01',NULL);
    INSERT INTO workouts(id,user_id,name,scheduled_datetime) VALUES ('w','a','Test','2026-01-01');
    INSERT INTO workout_exercises(id,workout_id,exercise_name) VALUES ('e','w','Squat');
    INSERT INTO exercise_sets(id,workout_exercise_id) VALUES ('s','e');
    INSERT INTO circuit_rounds(id,workout_id,round_number) VALUES ('r','w',1);
    INSERT INTO cardio_entries(id,workout_id) VALUES ('c','w');
    INSERT INTO cardio_intervals(id,cardio_entry_id) VALUES ('i','c');
  `);
  const counts = () => ["user_preferences","training_max_history","weight_history","workouts",
    "workout_exercises","exercise_sets","circuit_rounds","cardio_entries","cardio_intervals"]
    .map(table => sqlite.prepare("SELECT COUNT(*) AS n FROM " + table).get().n);
  expect(counts()).toEqual(Array(9).fill(1));
  expect(await profileService.cacheProfile({
    id: "a", full_name: "Updated", created_at: "2020", updated_at: "2021",
  } as any)).toBe(true);
  expect(counts()).toEqual(Array(9).fill(0));
});

it("distinguishes a committed save after a session change without retrying", async () => {
  await cache(remote);
  await mount();
  const original = service.updateUserPreferences;
  let release!: () => void;
  let committed!: () => void;
  const ready = new Promise<void>(resolve => { committed = resolve; });
  jest.spyOn(service, "updateUserPreferences").mockImplementationOnce(async (...args) => {
    const result = await original(...args);
    committed();
    await new Promise<void>(resolve => { release = resolve; });
    return result;
  });
  const result = context.updateUserPreferences({ user_id: "a", email_tips: false });
  await ready;
  mockAuth.user.id = "b";
  mockAuth.sessionKey++;
  await act(async () => { tree!.update(view() as any); });
  release();
  expect(await result).toBe("committed-unpublished");
  expect(context.userPreferences?.user_id).toBe("b");
  expect((await service.getUserPreferences("a"))?.email_tips).toBe(false);
  expect(queue()).toHaveLength(1);
});
