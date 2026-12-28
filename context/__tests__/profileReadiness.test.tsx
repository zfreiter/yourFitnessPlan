import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createRequire } from "module";
import { mkdtempSync, unlinkSync, rmdirSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { SyncProvider, useSync } from "../SyncContext";
import { ProfileProvider, useProfile } from "../profileContext";
import { profileService } from "@/services/profileService";
import { syncService } from "@/services/syncService";
import { supabase } from "@/lib/supabaseClient";
import { SCHEMA_STATEMENTS } from "@/services/schema";

const mockAuth = { user: { id: "a" }, sessionKey: 1,
  isCurrentSession: (owner: string, key: number): boolean => owner === mockAuth.user.id && key === mockAuth.sessionKey };
const current = (owner: string) => owner === mockAuth.user.id;
const mockWorkoutRead = jest.fn();
const mockWorkoutWrite = jest.fn();
let mockOnline = true;
const mockRemote = jest.fn();
const { DatabaseSync } = createRequire(__filename)("node:sqlite");
let mockDb: any;
let mockAfterWrite: ((sql: string) => void) | undefined;
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/AppInitContext", () => ({ useAppInit: () => ({ isDbReady: true }) }));
jest.mock("@/lib/supabaseClient", () => ({
  supabase: { from: (table: string) => {
    if (table === "profiles") return {
      select: () => ({ eq: (key: string, id: string) => mockRemote("select", key, id) }),
      update: (patch: object) => ({ eq: (key: string, id: string) => ({
        select: () => mockRemote("update", patch, key, id),
      }) }),
    };
    if (table === "user_preferences") return { select: () => ({ eq: () => ({ error: new Error("Unavailable") }) }) };
    if (table !== "workouts") throw new Error(table);
    const query = { select: () => query, eq: () => query, order: () => query, range: mockWorkoutRead,
      update: () => ({ eq: mockWorkoutWrite }) };
    return query;
  } },
}));
jest.mock("@/services/database", () => ({
  getDB: async () => ({
    getFirstAsync: async (sql: string, args: unknown[]) => mockDb.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, args: unknown[]) => mockDb.prepare(sql).all(...args),
    withExclusiveTransactionAsync: async (task: any) => {
      mockDb.exec("BEGIN EXCLUSIVE");
      try {
        await task(await require("@/services/database").getDB());
        mockDb.exec("COMMIT");
      } catch (error) { mockDb.exec("ROLLBACK"); throw error; }
    },
    runAsync: async (sql: string, args: unknown[]) => {
      const result = mockDb.prepare(sql).run(...args);
      mockAfterWrite?.(sql);
      return { changes: result.changes, lastInsertRowId: result.lastInsertRowid };
    },
  }),
}));
jest.mock("@/services/workoutTemplateUploadFlag", () => ({ isWorkoutTemplateUploadEnabled: () => false }));
jest.mock("@react-native-community/netinfo", () => ({
  fetch: async () => ({ isConnected: mockOnline, isInternetReachable: mockOnline }),
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));
jest.mock("react-native", () => ({ Text: "Text" }));

const data = { id: "a", full_name: "Ada", age: null, username: null, avatar_url: null, gender: null, current_weight: null, current_height: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
let sync: ReturnType<typeof useSync>;
let profile: ReturnType<typeof useProfile>;
let tree: TestRenderer.ReactTestRenderer | undefined;
function Probe() {
  sync = useSync();
  profile = useProfile();
  return null;
}
const view = () => <SyncProvider><ProfileProvider><Probe /></ProfileProvider></SyncProvider>;
async function mount() {
  await act(async () => { tree = TestRenderer.create(view()); });
}
beforeEach(() => {
  mockAuth.user = { id: "a" };
  mockOnline = true;
  mockAfterWrite = undefined;
  syncService.setAuthenticatedUser("a");
  mockWorkoutRead.mockReset().mockResolvedValue({ data: [] });
  mockWorkoutWrite.mockReset().mockResolvedValue({ error: null });
  mockRemote.mockReset().mockResolvedValue({ data: [data], error: null });
  mockDb = new DatabaseSync(":memory:");
  mockDb.exec("PRAGMA foreign_keys=ON");
  SCHEMA_STATEMENTS.forEach(sql => mockDb.exec(sql));
});
afterEach(() => {
  act(() => { tree?.unmount(); });
  tree = undefined;
  mockDb.close();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it("persists the remote profile before publishing readiness", async () => {
  await mount();
  expect(await profileService.getProfile("a", current)).toMatchObject(data);
  expect(profile.profile).toMatchObject(data);
  expect(sync.isProfileSet).toBe(true);
  expect(mockRemote).toHaveBeenCalledTimes(1);
});

it("reports a rejected upsert and keeps the offline profile", async () => {
  mockDb.exec("INSERT INTO profiles(id, full_name) VALUES ('a','Local'); PRAGMA query_only=ON");
  expect(await syncService.hydrateProfile(supabase, "a", jest.fn())).toBe(false);
  mockOnline = false;
  mockRemote.mockClear();
  await mount();
  expect(mockRemote).not.toHaveBeenCalled();
  expect(profile.profile?.full_name).toBe("Local");
  expect(sync.isProfileSet).toBe(true);
});

it("settles without readiness on write failure and recovers on explicit reset", async () => {
  mockDb.exec("PRAGMA query_only=ON");
  await mount();
  expect(await profileService.getProfile("a", current)).toBeNull();
  expect(sync.isProfileSet).toBe(false);
  expect(profile.profile).toBeNull();
  expect(sync.isSyncLoading || profile.isLoading).toBe(false);
  expect(mockWorkoutRead).not.toHaveBeenCalled();
  expect(mockRemote).toHaveBeenCalledTimes(1);
  mockDb.exec("PRAGMA query_only=OFF");
  await act(async () => { await sync.resetSync(); });
  expect(sync.isProfileSet).toBe(true);
  expect(profile.profile).toMatchObject(data);
  expect(mockRemote).toHaveBeenCalledTimes(2);
  expect(mockWorkoutRead).toHaveBeenCalledTimes(1);
});

it("invalidates readiness when a second local read cannot find a committed profile", async () => {
  mockDb.exec("PRAGMA query_only=ON");
  jest.spyOn(profileService, "getProfile").mockResolvedValueOnce(data);
  mockOnline = false;
  await mount();
  expect(mockRemote).not.toHaveBeenCalled();
  expect(profile.profile).toBeNull();
  expect(profile.isLoading).toBe(false);
  expect(sync.isProfileSet).toBe(false);
});

it("ignores a late remote response after switching accounts", async () => {
  let finish!: () => void;
  mockRemote.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ data: [data] }); }));
  await mount();
  const staleReset = sync.resetSync;
  mockDb.exec("INSERT INTO profiles(id) VALUES ('b')");
  syncService.setAuthenticatedUser("b");
  mockOnline = false;
  mockAuth.user = { id: "b" };
  mockAuth.sessionKey++;
  await act(async () => { tree!.update(view()); });
  await act(async () => { finish(); await staleReset(); });
  expect(profile.profile?.id).toBe("b");
  expect(sync.isProfileSet).toBe(true);
  expect(mockRemote).toHaveBeenCalledTimes(1);
  expect(mockWorkoutRead).not.toHaveBeenCalled();
  expect(mockDb.prepare("SELECT * FROM profiles WHERE id='a'").get()).toBeUndefined();
});

const local = () => profileService.getProfile("a", current);
const queue = () => mockDb.prepare("SELECT * FROM sync_queue WHERE table_name='profiles' ORDER BY id").all();
const save = (patch: object) => profileService.updateProfile("a", patch, current);
const seed = () => mockDb.exec("INSERT INTO profiles(id, full_name, age, current_weight, current_height) VALUES ('a','Local',30,72.25,172.5)");
const manual = (publish = jest.fn()) => syncService.refreshWorkouts(supabase, "a", undefined, publish);

it("refreshes cached startup once, publishes a complete offline edit and sends only explicit changes on refresh", async () => {
  seed();
  const original = { ...data, full_name: "Local", age: 0, current_weight: 72.25, current_height: 172.5 };
  mockRemote.mockResolvedValueOnce({ data: [original] });
  await mount();
  expect(mockRemote.mock.calls).toEqual([["select", "id", "a"]]);
  expect(profile.profile).toMatchObject(original);
  mockOnline = false;
  await act(async () => { await profile.updateProfile({ age: null, current_weight: 80.75 }); });
  expect(profile.profile).toMatchObject({ ...original, age: null, current_weight: 80.75 });
  expect(JSON.parse(queue()[0].data)).toEqual({ version: 1, patch: { age: null, current_weight: 80.75 } });
  mockOnline = true;
  await act(async () => {});
  expect(mockRemote).toHaveBeenCalledTimes(1);
  const committed = { ...original, username: "server", age: null, current_weight: 80.75 };
  mockRemote.mockResolvedValueOnce({ data: [committed] });
  await act(async () => { await sync.refreshWorkouts(); });
  expect(mockRemote.mock.calls[1]).toEqual(["update", { age: null, current_weight: 80.75 }, "id", "a"]);
  expect(mockRemote).toHaveBeenCalledTimes(2);
  expect(profile.profile).toMatchObject(committed);
  expect(queue()[0].synced).toBe(1);
});

it("requires a local row and authorized owner, rejects immutable fields, and skips unchanged values", async () => {
  await expect(save({ age: 31 })).rejects.toThrow(/Missing/);
  seed();
  await expect(profileService.updateProfile("b", { age: 42 }, current)).rejects.toThrow(/session/);
  await expect(profileService.getProfile("b", current)).rejects.toThrow(/session/);
  await expect(profileService.updateProfile("a", { age: 42 }, () => false)).rejects.toThrow(/session/);
  for (const patch of [{ id: "b" }, { created_at: "x" }, { updated_at: "x" }, { email: "x" },
    { age: 2.5 }, { current_weight: 0 }, { current_height: 251 }, { gender: "bad" }, { username: undefined }]) {
    await expect(save(patch)).rejects.toThrow();
  }
  await save({ age: 30 });
  expect(queue()).toEqual([]);
  expect(mockRemote).not.toHaveBeenCalled();
});

it.each(["BEFORE UPDATE ON profiles BEGIN SELECT RAISE(IGNORE)",
  "BEFORE INSERT ON sync_queue BEGIN SELECT RAISE(IGNORE)",
  "AFTER INSERT ON sync_queue BEGIN DELETE FROM sync_queue WHERE id=NEW.id",
  "BEFORE INSERT ON sync_queue BEGIN SELECT RAISE(ABORT,'full')"])("rolls back local saves on %s", async trigger => {
  seed();
  const before = await local();
  mockDb.exec("CREATE TRIGGER fail " + trigger + "; END");
  await expect(save({ age: 40 })).rejects.toThrow();
  expect(await local()).toEqual(before);
  expect(queue()).toEqual([]);
});

it("rolls back edits if the session expires inside the transaction", async () => {
  seed();
  let valid = true;
  mockAfterWrite = sql => { if (sql.includes("INSERT INTO sync_queue")) valid = false; };
  await expect(profileService.updateProfile("a", { age: 40 }, () => valid)).rejects.toThrow(/session/);
  expect((await local())?.age).toBe(30);
  expect(queue()).toEqual([]);
});

it("consolidates patches by ID and preserves non-conflicting remote changes", async () => {
  seed();
  await save({ age: 40, username: "edited" });
  await save({ current_height: null, age: 41 });
  mockDb.exec("UPDATE sync_queue SET created_at='2099-01-01' WHERE id=1");
  const patch = { username: "edited", current_height: null, age: 41 };
  mockRemote.mockResolvedValueOnce({ data: [{ ...data, ...patch, gender: "other" }] });
  await manual();
  expect(mockRemote.mock.calls).toEqual([["update", patch, "id", "a"]]);
  expect(await local()).toMatchObject({ ...data, ...patch, gender: "other" });
  expect(queue().map((entry: any) => entry.synced)).toEqual([1, 1]);
});

it.each([false, true])("defers sparse and full legacy snapshots while workout sync succeeds (newer patch: %s)", async newer => {
  seed();
  for (const entry of [{ id: "a", age: 20 }, data, { version: 1, patch: { id: "a" } }]) {
    await syncService.addToSyncQueue("a", "profiles", "a", "update", entry);
  }
  const legacy = queue();
  if (newer) await save({ age: 41 });
  mockDb.exec("INSERT INTO workouts(id,user_id,name,scheduled_datetime) VALUES ('w','a','Lift','2026-01-01')");
  await syncService.addToSyncQueue("a", "workouts", "w", "update", { id: "w", user_id: "a", name: "Lift" });
  const publish = jest.fn();
  mockRemote.mockResolvedValueOnce({ data: [{ ...data, age: 41 }] });
  expect(await manual(publish)).toEqual({ success: true });
  expect(publish).toHaveBeenCalledWith("unresolved");
  expect(mockRemote.mock.calls).toEqual([newer ? ["update", { age: 41 }, "id", "a"] : ["select", "id", "a"]]);
  expect(mockWorkoutWrite).toHaveBeenCalledTimes(1);
  mockRemote.mockResolvedValueOnce({ data: [{ ...data, age: 42 }] });
  await manual();
  expect(queue().slice(0, 3)).toEqual(legacy);
  if (newer) expect(queue()[3].synced).toBe(1);
  expect(await local()).toMatchObject({ full_name: "Local", age: newer ? 42 : 30 });
});

it("keeps field confirmations across cleanup and SQLite reopen, isolated by owner and queue order", async () => {
  seed();
  mockDb.exec("INSERT INTO profiles(id,age) VALUES ('b',25)");
  for (const owner of ["a", "b"]) {
    await syncService.addToSyncQueue(owner, "profiles", owner, "update", { age: 10 });
  }
  const legacy = queue();
  await save({ age: 41 });
  mockRemote.mockResolvedValueOnce({ data: [{ ...data, age: 41 }] });
  await manual();
  mockDb.exec("DELETE FROM sync_queue WHERE synced=1");
  expect(queue()).toEqual(legacy);
  const dir = mkdtempSync(join(tmpdir(), "profile-sync-"));
  const file = join(dir, "test.db");
  mockDb.prepare("VACUUM INTO ?").run(file);
  const memory = mockDb;
  mockDb = new DatabaseSync(file);
  try {
    await manual();
    expect(await local()).toMatchObject({ age: null, full_name: "Local" });
    mockRemote.mockResolvedValueOnce({ data: [{ ...data, age: 43 }] });
    await manual();
    expect((await local())?.age).toBe(43);
    await syncService.addToSyncQueue("a", "profiles", "a", "update", { full_name: "Unknown" });
    await manual();
    expect((await local())?.age).toBe(43);
    syncService.setAuthenticatedUser("b");
    mockRemote.mockResolvedValueOnce({ data: [{ ...data, id: "b", age: 55 }] });
    expect(await syncService.hydrateProfile(supabase, "b", jest.fn())).toBe(true);
    expect(mockDb.prepare("SELECT age FROM profiles WHERE id='b'").get().age).toBe(25);
    expect(queue().slice(0, 2)).toEqual(legacy);
  } finally {
    mockDb.close();
    mockDb = memory;
    unlinkSync(file);
    rmdirSync(dir);
  }
});

it.each(["response", "metadata", "cache", "session"])("retains legacy protection after %s failure", async reason => {
  seed();
  await syncService.addToSyncQueue("a", "profiles", "a", "update", { age: 20 });
  const before = await save({ age: 41 });
  const entries = queue();
  const meta = () => mockDb.prepare("SELECT * FROM app_meta WHERE key LIKE 'profile-confirmed:%'").all();
  if (reason === "metadata") mockDb.exec("CREATE TRIGGER fail BEFORE INSERT ON app_meta BEGIN SELECT RAISE(IGNORE); END");
  if (reason === "cache") mockDb.exec("CREATE TRIGGER fail BEFORE UPDATE ON profiles BEGIN SELECT RAISE(ABORT,'full'); END");
  if (reason === "session") mockAfterWrite = sql => {
    if (sql.includes("app_meta")) syncService.invalidateUserSync("a");
  };
  mockRemote.mockResolvedValueOnce({ data: [{ ...data, age: reason === "response" ? 42 : 41 }] });
  if (reason === "session") await expect(manual()).rejects.toThrow();
  else await manual();
  expect(meta()).toEqual([]);
  expect(queue()).toEqual(entries);
  expect(await local()).toEqual(before);
});

it("publishes explicit nulls committed while an upload is in flight", async () => {
  seed();
  mockOnline = false;
  await mount();
  await act(async () => { await profile.updateProfile({ age: 40 }); });
  mockOnline = true;
  mockRemote.mockImplementationOnce(async () => {
    await profile.updateProfile({ age: null, current_weight: null });
    return { data: [{ ...data, age: 40, current_weight: 80 }] };
  });
  await act(async () => { await sync.refreshWorkouts(); });
  expect(await local()).toMatchObject({ age: null, current_weight: null });
  expect(profile.profile).toMatchObject({ age: null, current_weight: null });
  expect(queue().map((row: any) => row.synced)).toEqual([1, 0]);
});

it.each(["2000-02-29T23:59:59.123456+05:30", "2024-02-29T01:02:03.1-0700", "2026-01-01 00:00:00+14:00"])(
  "retains valid server timestamp %s", async updated_at => {
    seed();
    await save({ age: null });
    mockRemote.mockResolvedValueOnce({ data: [{ ...data, updated_at }] });
    await manual();
    expect((await local())?.updated_at).toBe(updated_at);
    expect(queue()[0].synced).toBe(1);
  });

it.each([false, true])("protects a same-field edit committed during a remote request (upload: %s)", async uploading => {
  seed();
  if (uploading) await save({ age: 40 });
  mockRemote.mockImplementationOnce(async () => {
    await save({ age: 42, current_weight: 65.75 });
    return { data: [{ ...data, age: 40 }] };
  });
  await manual();
  expect(await local()).toMatchObject({ age: 42, current_weight: 65.75, full_name: "Ada" });
  expect(queue().map((entry: any) => entry.synced)).toEqual(uploading ? [1, 0] : [0]);
  expect(mockRemote).toHaveBeenCalledTimes(1);
});

it.each([{ data: [] }, { data: null }, { data: [data, data] }, { error: new Error("denied") },
  ...[{ id: "b" }, { username: undefined }, { full_name: 3 }, { age: 31 }, { gender: "invalid" },
    { current_weight: 500 }, { current_height: -1 }, { updated_at: null }, { created_at: "bad" },
    { created_at: "2026-02-30T00:00:00Z" }, { updated_at: "2026-02-01" },
    { updated_at: "1900-02-29T00:00:00Z" }, { created_at: "2026-04-31T00:00:00Z" },
    { updated_at: "2026-01-01T00:00:00" }, { updated_at: "2026-01-01T24:00:00Z" },
    { created_at: "2026-01-01T00:60:00Z" }, { updated_at: "2026-01-01T00:00:60Z" },
    { created_at: "2026-01-01T00:00:00+14:01" }, { updated_at: "2026-01-01T00:00:00-01:60" }]
    .map(invalid => ({ data: [{ ...data, ...invalid }] }))])("rejects unconfirmed response %# without acknowledging", async result => {
  seed();
  const before = await save({ age: null });
  mockRemote.mockResolvedValueOnce(result);
  const publish = jest.fn();
  await manual(publish);
  expect(publish).toHaveBeenCalledWith("failed");
  expect(mockRemote).toHaveBeenCalledTimes(1);
  expect(await local()).toEqual(before);
  expect(queue()[0].synced).toBe(0);
});

it.each(["merge", "payload", "session"])("rolls back exact acknowledgments on a %s failure", async reason => {
  seed();
  await save({ age: 40 });
  const before = await save({ age: null });
  mockRemote.mockImplementationOnce(() => {
    if (reason === "merge") mockDb.exec("CREATE TRIGGER fail BEFORE UPDATE ON profiles BEGIN SELECT RAISE(ABORT,'full'); END");
    if (reason === "payload") mockDb.exec("UPDATE sync_queue SET data='{}' WHERE id=2");
    if (reason === "session") {
      mockAfterWrite = sql => { if (sql.includes("INSERT INTO profiles")) syncService.invalidateUserSync("a"); };
    }
    return { data: [data] };
  });
  const publish = jest.fn();
  if (reason === "session") await expect(manual(publish)).rejects.toThrow();
  else await manual(publish);
  expect(publish).not.toHaveBeenCalledWith("synced");
  expect(await local()).toEqual(before);
  expect(queue().map((entry: any) => entry.synced)).toEqual([0, 0]);
});

it("does not initialize or make requests offline without a cached profile", async () => {
  mockOnline = false;
  await mount();
  expect(sync.isProfileSet || sync.isSyncLoading).toBe(false);
  expect(mockRemote).not.toHaveBeenCalled();
});

it("ignores an upload completing after logout and same-owner re-login", async () => {
  seed();
  const before = await save({ age: null });
  mockRemote.mockImplementationOnce(() => {
    syncService.setAuthenticatedUser(null);
    syncService.setAuthenticatedUser("a");
    return { data: [data] };
  });
  const publish = jest.fn();
  await expect(manual(publish)).rejects.toThrow();
  expect(publish).not.toHaveBeenCalled();
  expect(await local()).toEqual(before);
  expect(queue()[0].synced).toBe(0);
});

it("does not replace a newer save with a delayed context reload", async () => {
  await mount();
  let finish!: (value: typeof data) => void;
  jest.spyOn(profileService, "getProfile").mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => { await sync.refreshWorkouts(); });
  await act(async () => { await profile.updateProfile({ full_name: "New edit" }); });
  await act(async () => finish(data));
  expect(profile.profile?.full_name).toBe("New edit");
  expect((await local())?.full_name).toBe("New edit");
  expect(queue()[0].synced).toBe(0);
});

it("serializes startup and manual refresh and never uploads the same patch twice", async () => {
  seed();
  await save({ age: null });
  const publish = jest.fn();
  await Promise.all([syncService.sync(supabase, "a", undefined, publish), manual(publish)]);
  expect(mockRemote.mock.calls.map(call => call[0])).toEqual(["update", "select"]);
  expect(publish.mock.calls).toEqual([["synced"], ["synced"]]);
  expect(queue()[0].synced).toBe(1);
});

it("rejects the wrong authenticated owner before remote access", async () => {
  seed();
  syncService.setAuthenticatedUser("b");
  await expect(manual()).rejects.toThrow();
  expect(mockRemote).not.toHaveBeenCalled();
});

it("does not give a missing remote profile readiness or create it", async () => {
  mockRemote.mockResolvedValueOnce({ data: [] });
  await mount();
  expect(sync.isProfileSet || sync.isSyncLoading).toBe(false);
  expect(await local()).toBeNull();
  expect(mockRemote.mock.calls).toEqual([["select", "id", "a"]]);
});
