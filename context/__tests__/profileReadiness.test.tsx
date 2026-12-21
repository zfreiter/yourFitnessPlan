import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createRequire } from "module";
import { SyncProvider, useSync } from "../SyncContext";
import { ProfileProvider, useProfile } from "../profileContext";
import { profileService } from "@/services/profileService";
import { syncService } from "@/services/syncService";
import { SCHEMA_STATEMENTS } from "@/services/schema";

const mockAuth = { user: { id: "a" }, sessionKey: 1 };
const mockRemote = jest.fn();
const { DatabaseSync } = createRequire(__filename)("node:sqlite");
let mockDb: any;
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/AppInitContext", () => ({ useAppInit: () => ({ isDbReady: true }) }));
jest.mock("@/lib/supabaseClient", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ single: mockRemote }) }) }) },
}));
jest.mock("@/services/database", () => ({
  getDB: async () => ({
    getFirstAsync: async (sql: string, args: unknown[]) => mockDb.prepare(sql).get(...args) ?? null,
    runAsync: async (sql: string, args: unknown[]) => mockDb.prepare(sql).run(...args),
  }),
}));
jest.mock("@/services/workoutTemplateUploadFlag", () => ({ isWorkoutTemplateUploadEnabled: () => false }));
jest.mock("@/services/syncService", () => ({ syncService: {
  sync: jest.fn(), isSyncActive: () => false, subscribeSyncActivity: () => () => {},
} }));
jest.mock("react-native", () => ({ Text: "Text" }));

const data = { id: "a", full_name: "Ada", created_at: "2026-01-01", updated_at: "2026-01-01" };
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
  mockRemote.mockReset().mockResolvedValue({ data, error: null });
  mockDb = new DatabaseSync(":memory:");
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
  expect(await profileService.getProfile("a")).toMatchObject(data);
  expect(profile.profile).toMatchObject(data);
  expect(sync.isProfileSet).toBe(true);
  expect(mockRemote).toHaveBeenCalledTimes(1);
});

it("returns null on a rejected upsert and keeps the offline profile", async () => {
  mockDb.exec("INSERT INTO profiles(id, full_name) VALUES ('a','Local'); PRAGMA query_only=ON");
  expect(await profileService.fetchAndCacheProfile("a")).toBeNull();
  mockRemote.mockClear();
  await mount();
  expect(mockRemote).not.toHaveBeenCalled();
  expect(profile.profile?.full_name).toBe("Local");
  expect(sync.isProfileSet).toBe(true);
});

it("settles without readiness on write failure and recovers on explicit reset", async () => {
  mockDb.exec("PRAGMA query_only=ON");
  await mount();
  expect(await profileService.getProfile("a")).toBeNull();
  expect(sync.isProfileSet).toBe(false);
  expect(profile.profile).toBeNull();
  expect(sync.isSyncLoading || profile.isLoading).toBe(false);
  expect(syncService.sync).not.toHaveBeenCalled();
  expect(mockRemote).toHaveBeenCalledTimes(1);
  mockDb.exec("PRAGMA query_only=OFF");
  await act(async () => { await sync.resetSync(); });
  expect(sync.isProfileSet).toBe(true);
  expect(profile.profile).toMatchObject(data);
  expect(mockRemote).toHaveBeenCalledTimes(2);
  expect(syncService.sync).toHaveBeenCalledTimes(1);
});

it("withholds ProfileContext fallback data when its write fails", async () => {
  mockDb.exec("PRAGMA query_only=ON");
  jest.spyOn(profileService, "getProfile").mockResolvedValueOnce(data);
  await mount();
  expect(mockRemote).toHaveBeenCalledTimes(1);
  expect(profile.profile).toBeNull();
  expect(profile.isLoading).toBe(false);
  expect(sync.isProfileSet).toBe(false);
});

it("ignores a late remote response after switching accounts", async () => {
  let finish!: () => void;
  mockRemote.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ data }); }));
  await mount();
  const staleReset = sync.resetSync;
  mockDb.exec("INSERT INTO profiles(id) VALUES ('b')");
  mockAuth.user = { id: "b" };
  mockAuth.sessionKey++;
  await act(async () => { tree!.update(view()); });
  await act(async () => { finish(); await staleReset(); });
  expect(profile.profile?.id).toBe("b");
  expect(sync.isProfileSet).toBe(true);
  expect(mockRemote).toHaveBeenCalledTimes(1);
  expect(syncService.sync).toHaveBeenCalledTimes(1);
});
