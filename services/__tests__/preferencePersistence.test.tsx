import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createRequire } from "module";
import { UserPreferenceProvider, useUserPreference } from "@/context/userPreferenceContext";
import { getDB } from "../database";
import { WORKOUT_TEMPLATE_SCHEMA_STATEMENTS } from "../workoutTemplateSchema";
import { SCHEMA_STATEMENTS } from "../schema";
import { withLocalTransaction } from "../localTransaction";
import { queueOwnedDeletion } from "../ownedDeletion";
import { registerLocalCreation, claimUpload } from "../uploadLifecycle";
import { syncService } from "../syncService";
import { profileService } from "../profileService";
import { reconcilePreferences } from "../preferenceSync";
import { preferenceDefaults } from "../preferenceValues";
import { userPreferenceService as service } from "../userPreferenceService";

const mockAuth = { user: { id: "a" }, sessionKey: 1, isLoading: false };
let mockPreferenceRevision = 0;
const mockRemote = jest.fn();
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/SyncContext", () => ({ useSync: () => ({ isProfileSet: true, preferenceRevision: mockPreferenceRevision }) }));
jest.mock("@/lib/supabaseClient", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mockRemote, single: mockRemote }) }) }) },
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
  mockPreferenceRevision = 0;
  mockRemote.mockReset().mockResolvedValue({ data: null, error: null });
  sqlite = new DatabaseSync(":memory:");
  SCHEMA_STATEMENTS.forEach(sql => sqlite.exec(sql));
  sqlite.exec("PRAGMA foreign_keys=ON; INSERT INTO profiles(id) VALUES ('a'), ('b')");
  const db: any = {
    getFirstAsync: async (sql: string, args: any[]) => sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, args: any[]) => sqlite.prepare(sql).all(...args),
    runAsync: async (sql: string, args: any[]) => {
      const result = sqlite.prepare(sql).run(...args);
      return { changes: result.changes, lastInsertRowId: result.lastInsertRowid };
    },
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
  await cache(remote);
  await mount();
  expect(context.userPreferences).toEqual(remote);
  expect(await cache()).toEqual(remote);
  expect(await service.getUserPreferences("b")).toBeNull();
  expect(queue()).toEqual([]);
});

it("initializes canonical defaults locally without starting a second remote request", async () => {
  await mount();
  expect(mockRemote).not.toHaveBeenCalled();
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
  expect(JSON.parse(queue()[1].data)).toEqual({ version: 1, user_id: "a", email_tips: false });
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
  await cache(remote);
  await mount();
  let resolve!: (value: any) => void;
  jest.spyOn(service, "getUserPreferences").mockReturnValueOnce(new Promise(done => { resolve = done; }));
  mockPreferenceRevision++;
  await act(async () => tree!.update(view() as any));
  await act(async () => {
    expect(await context.updateUserPreferences({ user_id: "a", theme: "light" })).toBe("saved");
  });
  const saved = await service.getUserPreferences("a");
  expect(saved?.updated_at).not.toBe(remote.updated_at);
  expect(saved?.created_at).toBe(remote.created_at);
  await act(async () => { resolve(remote); });
  expect(context.userPreferences).toEqual(saved);
  expect(queue()).toHaveLength(1);
});

it("discards a delayed local read after switching accounts", async () => {
  let resolve!: (value: any) => void;
  jest.spyOn(service, "getUserPreferences").mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await mount();
  mockAuth.user.id = "b";
  mockAuth.sessionKey++;
  await act(async () => { tree!.update(view() as any); });
  await act(async () => { resolve(remote); });
  expect(context.userPreferences?.user_id).toBe("b");
  expect(await service.getUserPreferences("a")).toBeNull();
});

describe("profile cache", () => {
  const profile = {
    id: "a", gender: null, full_name: "Alex Updated", username: "alex", avatar_url: "avatar.jpg",
    age: 33, current_weight: 72.25, current_height: 172,
    created_at: "2024-01-01T12:00:00Z", updated_at: "2026-04-02T10:00:00Z",
  };
  function hydrate(row: {id: string}, error?: Error) {
    syncService.setAuthenticatedUser(row.id);
    const client: any = { from: () => ({ select: () => ({ eq: () => ({ data: [row], error }) }) }) };
    return syncService.hydrateProfile(client, row.id, jest.fn());
  }
  const tables = [
    "user_preferences", "training_max_history", "weight_history", "workouts",
    "workout_exercises", "exercise_sets", "circuit_rounds", "cardio_entries", "cardio_intervals",
  ];
  const rows = (table: string) => sqlite.prepare("SELECT * FROM " + table + " ORDER BY rowid").all();
  const parent = (id = "a") => sqlite.prepare("SELECT rowid, * FROM profiles WHERE id=?").get(id);
  function snapshot() {
    expect(sqlite.prepare("PRAGMA foreign_keys").get().foreign_keys).toBe(1);
    expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    return Object.fromEntries([...tables, "exercises", "sync_queue", "sync_upload_lifecycle", "app_meta"]
      .map(table => [table, rows(table)]));
  }

  beforeEach(() => {
    jest.spyOn(syncService, "isOnline").mockResolvedValue(true);
    WORKOUT_TEMPLATE_SCHEMA_STATEMENTS.forEach(sql => sqlite.exec(sql));
    sqlite.exec(`
      UPDATE profiles SET full_name='Original', email='a@example.org', gender='other' WHERE id='a';
      INSERT INTO exercises(id,name) VALUES ('squat','Squat'),('press','Press');
    `);
  });

  async function seed(id: "a" | "b", legacy = false) {
    await service.cacheUserPreferences(id, { ...remote, user_id: id }, current);
    await service.updateUserPreferences(id, { user_id: id, email_tips: false }, current);
    sqlite.exec(`
      INSERT INTO training_max_history VALUES ('${id}-max','${id}','Squat',135.75,'2026-03-20','2026-03-20');
      INSERT INTO weight_history VALUES ('${id}-weight','${id}',72.25,'2026-03-20','Morning');
      INSERT INTO workouts(id,user_id,name,type,scheduled_datetime,is_completed,completed_at) VALUES
        ('${id}-lift','${id}','Offline lift','strength','2026-04-01T12:00:00-07:00',0,NULL),
        ('${id}-gym','${id}','Edited circuit','circuit','2026-04-02T10:00:00Z',1,'2026-04-02T11:00:00Z'),
        ('${id}-run','${id}','Intervals','cardio','2026-04-03T13:00:00Z',0,NULL),
        ('${id}-old','${id}','Deleted','strength','2026-01-01',0,NULL);
      INSERT INTO circuit_rounds VALUES ('${id}-round','${id}-gym',1,45,'Round one');
      INSERT INTO workout_exercises(id,workout_id,exercise_id,exercise_name,exercise_order,circuit_id,group_type,round_number) VALUES
        ('${id}-press','${id}-lift','press','Press',2,NULL,NULL,NULL),
        ('${id}-squat','${id}-lift','squat','Squat',1,NULL,NULL,NULL),
        ('${id}-station','${id}-gym','press','Press',1,'${id}-round','circuit',1);
      INSERT INTO exercise_sets(id,workout_exercise_id,reps,weight,set_order) VALUES
        ('${id}-one','${id}-squat',8,135.75,1),('${id}-two','${id}-squat',6,138.25,2),
        ('${id}-three','${id}-press',5,102.5,1),('${id}-four','${id}-station',12,22.5,1);
      INSERT INTO cardio_entries(id,workout_id,activity,mode,duration,distance)
        VALUES ('${id}-entry','${id}-run','run','intervals',600,1.25);
      INSERT INTO cardio_intervals VALUES ('${id}-interval','${id}-entry',1,60,30,'z4',0.25,165);
    `);
    await withLocalTransaction(async db => {
      for (const [table, key] of [
        ["workouts", "lift"], ["workout_exercises", "squat"], ["workout_exercises", "press"],
        ["exercise_sets", "one"], ["exercise_sets", "two"], ["exercise_sets", "three"],
      ]) {
        const record = rows(table).find((row: any) => row.id === id + "-" + key);
        await registerLocalCreation(db, id, table, record.id);
        await syncService.addToSyncQueueInTransaction(db, id, table, record.id, "insert", record);
      }
      await syncService.addToSyncQueueInTransaction(db, id, "workouts", id + "-gym", "update",
        { id: id + "-gym", name: "Edited circuit" });
      if (legacy) await syncService.addToSyncQueueInTransaction(db, id, "profiles", id, "update",
        { id, full_name: "Original" });
      await queueOwnedDeletion(db, id, "workouts", id + "-old");
      await db.runAsync("DELETE FROM workouts WHERE id=?", [id + "-old"]);
    });
    const insert = queue().find((item: any) => item.record_id === id + "-lift");
    expect(await withLocalTransaction(db => claimUpload(db, id, insert))).toBe(true);
    const deletion = queue().find((item: any) => item.record_id === id + "-old");
    expect(rows("app_meta")).toContainEqual(expect.objectContaining({ key: "workout-delete-owner:" + deletion.id }));
  }

  it("preserves every dependent row and pending offline operation on recache", async () => {
    await seed("a", true);
    const before = snapshot();
    expect(tables.map(table => before[table].length)).toEqual([1,1,1,3,3,4,1,1,1]);
    expect(before.sync_queue).toHaveLength(10);
    const original = parent();
    const sync = jest.spyOn(syncService, "sync");
    expect(await hydrate(profile)).toBe(true);
    expect(snapshot()).toEqual(before);
    expect(parent()).toEqual({ ...original, created_at: profile.created_at, updated_at: profile.updated_at });
    expect(sync).not.toHaveBeenCalled();
    expect(mockRemote).not.toHaveBeenCalled();
  });

  it("inserts once with nullable fields and no queue writes", async () => {
    const first = { ...profile, id: "new", age: null, avatar_url: null };
    expect(await hydrate(first)).toBe(true);
    expect(await profileService.getProfile("new", id => id === "new")).toEqual({ ...first, avatar_url: null, gender: null, email: null });
    expect(queue()).toEqual([]);
  });

  it("isolates both owners during repeated and overlapping initialization", async () => {
    await seed("a");
    await seed("b");
    const before = snapshot();
    const a = parent();
    const b = parent("b");
    expect(await Promise.all([hydrate(profile), hydrate(profile)])).toEqual([true, true]);
    expect(parent()).toEqual({ ...a, ...profile });
    expect(parent("b")).toEqual(b);
    const next = { ...profile, full_name: "Changed", updated_at: "2026-05-01T00:00:00Z" };
    expect(await hydrate(next)).toBe(true);
    const other = { ...profile, id: "b", username: "blair", full_name: "Blair" };
    expect(await hydrate(other)).toBe(true);
    expect(parent()).toEqual({ ...a, ...next });
    expect(parent("b")).toEqual({ ...b, ...other });
    expect(rows("profiles")).toHaveLength(2);
    expect(snapshot()).toEqual(before);
  });

  it("retains the original state on initialization, validation and SQL failures, then retries", async () => {
    await seed("a");
    const before = snapshot();
    const original = parent();
    expect(await hydrate(profile, new Error("offline"))).toBe(false);
    for (const invalid of [{ age: 121 }, { current_weight: -1 }, { created_at: null }, { updated_at: null }]) {
      expect(await hydrate({ ...profile, ...invalid })).toBe(false);
    }
    sqlite.exec("PRAGMA query_only=ON");
    try {
      expect(await hydrate(profile)).toBe(false);
    } finally {
      sqlite.exec("PRAGMA query_only=OFF");
    }
    expect(parent()).toEqual(original);
    expect(snapshot()).toEqual(before);
    expect(await hydrate(profile)).toBe(true);
    expect(snapshot()).toEqual(before);
  });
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

describe("coordinated preference reconciliation", () => {
  const request = jest.fn();
  const getUser = jest.fn();
  const workoutRead = jest.fn();
  const workoutWrite = jest.fn();
  const client: any = {
    auth: { getUser },
    from(table: string) {
      if (table === "workouts") {
        const query = { select: () => query, eq: () => query, order: () => query, range: workoutRead,
          update: (data: object) => ({ eq: () => workoutWrite(data) }) };
        return query;
      }
      if (table !== "user_preferences") throw new Error(table);
      return {
        select: () => ({ eq: (key: string, owner: string) => request("read", key, owner) }),
        update: (patch: object) => ({ eq: (key: string, owner: string) => ({
          select: () => request("update", patch, key, owner),
        }) }),
        upsert: (data: object, options: object) => ({ select: () => request("initialize", data, options) }),
      };
    },
  };
  const reconcile = () => reconcilePreferences(client, "a", () => {});
  const row = (patch = {}) => ({ data: [{ ...remote, ...patch }] });
  const enqueue = (payload: object) => syncService.addToSyncQueue("a", "user_preferences", "a", "update", payload);
  beforeEach(() => {
    request.mockReset().mockResolvedValue(row());
    getUser.mockReset().mockResolvedValue({ data: { user: { id: "a" } } });
    workoutRead.mockReset().mockResolvedValue({ data: [] });
    workoutWrite.mockReset().mockResolvedValue({ error: null });
    jest.spyOn(syncService, "isOnline").mockResolvedValue(true);
    syncService.setAuthenticatedUser("a");
  });

  it("uses friends on new installs and explicitly supplies it on old installs without changing saved everyone", async () => {
    sqlite.exec("INSERT INTO user_preferences(user_id) VALUES ('a')");
    expect((await service.getUserPreferences("a"))?.who_can_send_workouts).toBe("friends");
    sqlite.exec("DROP TABLE user_preferences");
    sqlite.exec(SCHEMA_STATEMENTS.find(sql => sql.includes("EXISTS user_preferences"))!.replace("DEFAULT 'friends'", "DEFAULT 'everyone'"));
    sqlite.exec("INSERT INTO user_preferences(user_id) VALUES ('b')");
    expect(await cache()).toMatchObject({ ...preferenceDefaults, who_can_send_workouts: "friends" });
    expect(await service.cacheUserPreferences("b", null, current)).toMatchObject({ who_can_send_workouts: "everyone" });
    expect(queue()).toEqual([]);
  });

  it("hydrates offline then publishes one startup read and one manual read without echo writes", async () => {
    const publish = jest.fn(() => { mockPreferenceRevision++; });
    jest.mocked(syncService.isOnline).mockResolvedValueOnce(false);
    await mount();
    await syncService.sync(client, "a", publish);
    expect(request).not.toHaveBeenCalled();
    expect(context.userPreferences).toMatchObject(preferenceDefaults);
    await syncService.sync(client, "a", publish);
    expect(publish).toHaveBeenCalledWith("synced");
    await act(async () => tree!.update(view() as any));
    expect(context.userPreferences).toEqual(remote);
    request.mockResolvedValueOnce(row({ theme: "light" }));
    expect(await syncService.refreshWorkouts(client, "a", publish)).toEqual({ success: true });
    await act(async () => tree!.update(view() as any));
    expect(context.userPreferences?.theme).toBe("light");
    expect(request.mock.calls).toEqual([["read", "user_id", "a"], ["read", "user_id", "a"]]);
    expect(queue()).toEqual([]);
    expect(mockRemote).not.toHaveBeenCalled();
  });

  it("reads once on a fresh install and performs no write on an identical pull", async () => {
    await reconcile();
    expect(request).toHaveBeenCalledTimes(1);
    expect(await service.getUserPreferences("a")).toEqual(remote);
    sqlite.exec("CREATE TRIGGER no_update BEFORE UPDATE ON user_preferences BEGIN SELECT RAISE(ABORT,'unexpected'); END");
    await expect(reconcile()).resolves.toBe("synced");
  });

  it("combines versioned edits by ID including false, skipping other owners", async () => {
    await cache();
    await save({ rm_formula: "brzycki" });
    await save({ email_tips: true });
    await save({ email_tips: false, default_workout_visibility: "shareable" });
    sqlite.exec("UPDATE sync_queue SET created_at='2099-01-01' WHERE id=2");
    await syncService.addToSyncQueue("b", "user_preferences", "b", "update", { user_id: "b", theme: "dark" });
    expect(request).not.toHaveBeenCalled();
    const patch = { rm_formula: "brzycki", email_tips: false, default_workout_visibility: "shareable" };
    request.mockResolvedValueOnce(row(patch));
    await reconcile();
    expect(request.mock.calls).toEqual([["update", patch, "user_id", "a"]]);
    expect(queue().map((item: { synced: number }) => item.synced)).toEqual([1, 1, 1, 0]);
    expect(await service.getUserPreferences("a")).toEqual({ ...remote, ...patch });
  });

  it.each([
    { email_tips: false },
    { email_tips: false, theme: "light" },
    Object.fromEntries(Object.entries(preferenceDefaults).filter(([key]) => key !== "unit_system")),
    preferenceDefaults,
  ])("defers unversioned snapshot %# without uploading or replacing local values", async fields => {
    const local = await cache();
    await enqueue({ user_id: "a", ...fields });
    const before = queue();
    await expect(reconcile()).resolves.toBe("unresolved");
    expect(request.mock.calls).toEqual([["read", "user_id", "a"]]);
    expect(queue()).toEqual(before);
    expect(await service.getUserPreferences("a")).toEqual(local);
  });

  it("uploads only a newer versioned false and never replays the deferred true", async () => {
    await cache({ user_id: "a", email_tips: true });
    await enqueue({ user_id: "a", email_tips: true, allow_analytics: false });
    const deferred = queue()[0];
    const saved = await save({ email_tips: false });
    request.mockResolvedValueOnce(row({ email_tips: false }));
    await expect(reconcile()).resolves.toBe("unresolved");
    await expect(reconcile()).resolves.toBe("unresolved");
    expect(request.mock.calls).toEqual([
      ["update", { email_tips: false }, "user_id", "a"],
      ["read", "user_id", "a"],
    ]);
    expect(queue()).toEqual([deferred, expect.objectContaining({ synced: 1 })]);
    expect(await service.getUserPreferences("a")).toEqual(saved);
  });

  it("holds ambiguous legacy snapshots while newer explicit edits and workout uploads progress", async () => {
    await cache();
    await enqueue({ user_id: "a", ...preferenceDefaults });
    await save({ theme: "dark" });
    sqlite.exec("INSERT INTO workouts(id,user_id,name,scheduled_datetime) VALUES ('w','a','A','2026-01-01')");
    await syncService.addToSyncQueue("a", "workouts", "w", "update", { id: "w", user_id: "a", name: "A" });
    const publish = jest.fn();
    await syncService.sync(client, "a", publish);
    expect(publish).toHaveBeenCalledWith("unresolved");
    expect(request.mock.calls).toEqual([["update", { theme: "dark" }, "user_id", "a"]]);
    expect(workoutWrite).toHaveBeenCalledTimes(1);
    expect(queue().map((item: { synced: number }) => item.synced)).toEqual([0, 1, 1]);
    await expect(reconcile()).resolves.toBe("unresolved");
    expect(request.mock.calls[1]).toEqual(["read", "user_id", "a"]);
    expect(await service.getUserPreferences("a")).toMatchObject({ ...preferenceDefaults, theme: "dark" });
  });

  it.each([false, true])("preserves a newer same-field edit during a request (upload: %s)", async uploading => {
    await cache();
    if (uploading) await save({ theme: "dark" });
    request.mockImplementationOnce(async () => {
      await save({ theme: uploading ? "light" : "dark" });
      return row({ theme: uploading ? "dark" : "light" });
    });
    await reconcile();
    expect(queue().map((item: { synced: number }) => item.synced)).toEqual(uploading ? [1, 0] : [0]);
    expect(await service.getUserPreferences("a")).toMatchObject({ theme: uploading ? "light" : "dark", unit_system: "metric" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([row({ user_id: "b" }), row({ theme: null }), row({ theme: "light" }), row({ email_tips: 1 }),
    row({ unit_system: "bad" }), row({ unknown: true }), { data: [remote, remote] }, { data: null }, { error: { code: "42501" } },
    { error: { code: "401" } }])("rejects unconfirmed response %# and preserves pending edits", async result => {
    await cache();
    const saved = await save({ theme: "dark" });
    request.mockResolvedValueOnce(result);
    await expect(reconcile()).rejects.toBeDefined();
    expect(queue()[0].synced).toBe(0);
    expect(await service.getUserPreferences("a")).toEqual(saved);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not acknowledge a zero-row update when a record is visible", async () => {
    await cache();
    await save({ theme: "dark" });
    request.mockResolvedValueOnce({ data: [] });
    await expect(reconcile()).rejects.toThrow(/no row/);
    expect(queue()[0].synced).toBe(0);
    expect(request.mock.calls.map(call => call[0])).toEqual(["update", "read"]);
  });

  it("requires confirmed authentication before initializing", async () => {
    request.mockResolvedValueOnce({ data: [] });
    getUser.mockResolvedValueOnce({ data: { user: { id: "b" } } });
    await expect(reconcile()).rejects.toThrow(/owner/);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("initializes a missing remote row from canonical defaults without uploading cached values", async () => {
    await cache(remote);
    request.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce(row(preferenceDefaults));
    await reconcile();
    expect(request.mock.calls).toEqual([
      ["read", "user_id", "a"],
      ["initialize", { user_id: "a", ...preferenceDefaults }, { onConflict: "user_id", ignoreDuplicates: true }],
    ]);
    expect(getUser).toHaveBeenCalledTimes(1);
    expect(queue()).toEqual([]);
  });

  it("keeps a patch pending if conflict-safe initialization cannot confirm visibility", async () => {
    await cache();
    const saved = await save({ theme: "dark" });
    request.mockResolvedValue({ data: [] });
    await expect(reconcile()).rejects.toThrow(/unconfirmed/);
    expect(queue()[0].synced).toBe(0);
    expect(await service.getUserPreferences("a")).toEqual(saved);
  });

  it("rolls back earlier acknowledgments when a captured payload changes in flight", async () => {
    await cache();
    await save({ theme: "dark" });
    const saved = await save({ unit_system: "metric" });
    request.mockImplementationOnce(() => {
      sqlite.exec("UPDATE sync_queue SET data='{}' WHERE id=2");
      return row();
    });
    await expect(reconcile()).rejects.toThrow(/queue changed/);
    expect(queue().every((item: {synced: number}) => !item.synced)).toBe(true);
    expect(await service.getUserPreferences("a")).toEqual(saved);
  });

  it.each([false, true])("initializes only when missing with conflict protection (race: %s)", async race => {
    await cache();
    await save({ theme: "dark" });
    const initial = { ...preferenceDefaults, user_id: "a", theme: "dark" };
    request.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce(race ? { data: [] } : row(initial));
    await reconcile();
    expect(request.mock.calls[2]).toEqual(["initialize", initial, { onConflict: "user_id", ignoreDuplicates: true }]);
    expect(request).toHaveBeenCalledTimes(race ? 5 : 3);
    if (race) expect(request.mock.calls[4]).toEqual(["update", { theme: "dark" }, "user_id", "a"]);
    expect(queue()[0].synced).toBe(1);
    expect((await service.getUserPreferences("a"))?.unit_system).toBe(race ? "metric" : "us");
  });

  it("rolls back acknowledgment on merge failure", async () => {
    await cache();
    const saved = await save({ theme: "dark" });
    sqlite.exec("CREATE TRIGGER fail BEFORE UPDATE ON user_preferences BEGIN SELECT RAISE(ABORT,'failed'); END");
    await expect(reconcile()).rejects.toThrow();
    expect(queue()[0].synced).toBe(0);
    expect(await service.getUserPreferences("a")).toEqual(saved);
  });

  it("reports a network failure separately from workout success", async () => {
    await cache();
    await save({ theme: "dark" });
    request.mockRejectedValueOnce(new Error("offline"));
    const publish = jest.fn();
    await syncService.sync(client, "a", publish);
    expect(publish).toHaveBeenCalledWith("failed");
    expect(queue()[0].synced).toBe(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("serializes overlapping startup and refresh with no duplicate upload", async () => {
    await cache();
    await save({ theme: "dark" });
    const publish = jest.fn();
    await Promise.all([syncService.sync(client, "a", publish), syncService.refreshWorkouts(client, "a", publish)]);
    expect(request.mock.calls.map(call => call[0])).toEqual(["update", "read"]);
    expect(publish.mock.calls).toEqual([["synced"], ["synced"]]);
  });

  it.each([null, "b"])("rejects stale responses after changing owner to %s", async owner => {
    await cache();
    const saved = await save({ theme: "dark" });
    request.mockImplementationOnce(() => { syncService.setAuthenticatedUser(owner); return row(); });
    const publish = jest.fn();
    await expect(syncService.sync(client, "a", publish)).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
    expect(queue()[0].synced).toBe(0);
    expect(await service.getUserPreferences("a")).toEqual(saved);
  });
});
