import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createRequire } from "module";
import { SyncProvider, useSync } from "../SyncContext";
import { MaxLiftProvider, useMaxLift } from "../maxLiftContext";
import { supabase } from "@/lib/supabaseClient";
import { SCHEMA_STATEMENTS } from "@/services/schema";
import { maxLiftService } from "@/services/maxLiftService";
import { syncService } from "@/services/syncService";
import type { TrainingMax } from "@/types/interfaces/types";

const { DatabaseSync } = createRequire(__filename)("node:sqlite");
let mockDb: any;
let mockAfterWrite: ((sql: string) => void) | undefined;
let mockOnline = true;
const mockAuth = { user: { id: "a" }, sessionKey: 1,
  isCurrentSession: (id: string, key: number): boolean => id === mockAuth.user.id && key === mockAuth.sessionKey };
const mockHistory = jest.fn(), mockUpload = jest.fn(), mockWorkouts = jest.fn(), mockWrite = jest.fn();
const mockProfile = jest.fn();
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/AppInitContext", () => ({ useAppInit: () => ({ isDbReady: true }) }));
jest.mock("@/lib/supabaseClient", () => ({
  supabase: { from: (table: string) => {
    if (table === "training_max_history") return {
      upsert: mockUpload,
      select: () => ({ eq: (_key: string, owner: string) => ({ order: (by: string) => ({
        range: (first: number, last: number) => mockHistory(owner, by, first, last),
      }) }) }),
    };
    if (table === "profiles") return { select: () => ({ eq: mockProfile }) };
    if (table === "user_preferences") return { select: () => ({ eq: () => ({ error: "Unavailable" }) }) };
    if (table !== "workouts") throw new Error(table);
    const query = { select: () => query, eq: () => query, order: () => query, range: mockWorkouts,
      update: () => ({ eq: mockWrite }) };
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

const row = (n: number, patch: Partial<TrainingMax> = {}): TrainingMax => ({
  id: "00000000-0000-4000-8000-" + String(n).padStart(12, "0"), user_id: "a", exercise_name: "squat_1rm",
  one_rep_max: 100.125, tested_date: "2026-01-01", created_at: "2026-01-01T00:00:00Z", ...patch,
});
const rows = (): TrainingMax[] => mockDb.prepare("SELECT * FROM training_max_history ORDER BY id").all();
const queue = () => mockDb.prepare("SELECT * FROM sync_queue WHERE table_name='training_max_history' ORDER BY id").all();
const save = (weight = 80.125) => maxLiftService.insertMaxLifts("a",
  { squat_1rm: weight, squat_tested_date: "2026-02-28" }, { squat_1rm: true }, id => id === mockAuth.user.id);
const publish = jest.fn();
const refresh = () => syncService.refreshWorkouts(supabase, "a", undefined, undefined, publish);
const page = (data: TrainingMax[], count = data.length) => ({ data, count });
let tree: TestRenderer.ReactTestRenderer | undefined;
let maxes: ReturnType<typeof useMaxLift>;
let sync: ReturnType<typeof useSync>;
function Probe() { maxes = useMaxLift(); sync = useSync(); return null; }
async function mount() {
  await act(async () => { tree = TestRenderer.create(<SyncProvider><MaxLiftProvider><Probe /></MaxLiftProvider></SyncProvider>); });
}
beforeEach(() => {
  mockOnline = true;
  mockAuth.user = { id: "a" };
  mockAfterWrite = undefined;
  syncService.setAuthenticatedUser("a");
  mockDb = new DatabaseSync(":memory:");
  mockDb.exec("PRAGMA foreign_keys=ON");
  SCHEMA_STATEMENTS.forEach(sql => mockDb.exec(sql));
  mockDb.exec("INSERT INTO profiles(id) VALUES ('a'),('b')");
  mockUpload.mockReset().mockResolvedValue({error: null});
  mockHistory.mockReset().mockResolvedValue(page([]));
  mockWorkouts.mockReset().mockResolvedValue({data: []});
  mockWrite.mockReset().mockResolvedValue({error:null});
  mockProfile.mockReset().mockResolvedValue({data: [{id:"a", full_name:"Ada", age:null, gender:null,
    username:null, avatar_url:null, current_height:null, current_weight:null,
    created_at:"2025-01-01T00:00:00Z", updated_at:"2026-01-01T00:00:00Z"}]});
  publish.mockClear();
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  mockDb.close();
});

it("saves multiple exercises atomically, batches in queue order and confirms exact historical inserts", async () => {
  const multi = () => maxLiftService.insertMaxLifts("a", { squat_1rm: 85.12345, squat_tested_date:"2024-02-29",
    deadlift_1rm: 135.75, deadlift_tested_date:"2026-03-02" }, { squat_1rm:true, deadlift_1rm:true }, () => true);
  mockDb.exec("CREATE TRIGGER fail BEFORE INSERT ON sync_queue WHEN NEW.data LIKE '%deadlift%' BEGIN SELECT RAISE(IGNORE); END");
  expect((await multi()).success).toBe(false);
  expect(rows()).toEqual([]);
  expect(queue()).toEqual([]);
  mockDb.exec("DROP TRIGGER fail");
  expect((await multi()).success).toBe(true);
  const payload = queue().map((q: any) => JSON.parse(q.data));
  expect(payload.map((r: TrainingMax) => r.one_rep_max)).toEqual([85.12345,135.75]);
  expect(rows()).toHaveLength(2);
  expect(rows()).toEqual(expect.arrayContaining(payload));
  expect(mockUpload).not.toHaveBeenCalled();
  mockHistory.mockResolvedValue(page(rows()));
  await refresh();
  expect(mockUpload.mock.calls).toEqual([[payload,{onConflict:"id",ignoreDuplicates:true}]]);
  expect(mockHistory.mock.calls).toEqual([["a","id",0,499]]);
  expect(queue().map((q: any) => q.synced)).toEqual([1,1]);
  expect(publish).toHaveBeenCalledWith("synced");
});

it.each([0,-1,Infinity,NaN])("rejects invalid weight %s", async weight => {
  expect((await save(weight)).success).toBe(false);
  expect(queue()).toEqual([]);
});

it("rejects wrong owner and rolls back logout during a save", async () => {
  mockAuth.user.id = "b";
  expect((await save()).success).toBe(false);
  mockAuth.user.id = "a";
  mockAfterWrite = () => { mockAuth.user.id = "b"; };
  expect((await save()).success).toBe(false);
  expect(rows()).toEqual([]);
  expect(queue()).toEqual([]);
});

it("confirms only matching UUIDs after partial failure and recovers on explicit duplicate verification", async () => {
  await save(); await save(90);
  const [first, second] = rows();
  mockUpload.mockRejectedValueOnce(new Error("connection lost"));
  mockHistory.mockResolvedValueOnce(page([first, {...second, one_rep_max: 200}]));
  await refresh();
  expect(publish).toHaveBeenCalledWith("unresolved");
  expect(queue().find((q:any) => q.record_id === first.id).synced).toBe(1);
  expect(queue().find((q:any) => q.record_id === second.id).synced).toBe(0);
  expect(rows()).toEqual([first,second]);
  mockHistory.mockResolvedValueOnce(page(rows()));
  await refresh();
  expect(mockUpload.mock.calls[1][0]).toEqual([second]);
  expect(queue().every((q:any) => q.synced)).toBe(true);
  expect(publish).toHaveBeenLastCalledWith("synced");
});

it("leaves rejected inserts pending without blocking workout writes, pulls or looping", async () => {
  await save();
  mockDb.exec("INSERT INTO workouts(id,user_id,name,scheduled_datetime) VALUES ('w','a','Lift','2026-01-01')");
  await syncService.addToSyncQueue("a","workouts","w","update",{id:"w",user_id:"a",name:"Lift"});
  mockUpload.mockResolvedValue({error:"denied"});
  expect(await refresh()).toEqual({success:true});
  expect(mockWrite).toHaveBeenCalledTimes(1);
  expect(mockWorkouts).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(mockHistory).toHaveBeenCalledTimes(1);
  expect(queue()[0].synced).toBe(0);
  expect(publish).toHaveBeenCalledWith("unresolved");
});

it.each(["operation","owner","payload","identity","local"])("defers invalid %s without uploading", async reason => {
  await save();
  const alteration = { operation:"operation='update'", owner:"data=json_set(data,'$.user_id','b')",
    payload:"data='{'",identity:"record_id='invalid'",local:"data=json_set(data,'$.one_rep_max',200)" };
  mockDb.exec("UPDATE sync_queue SET " + alteration[reason as keyof typeof alteration]);
  const original = queue();
  await refresh();
  expect(mockUpload).not.toHaveBeenCalled();
  expect(queue()).toEqual(original);
  expect(publish).toHaveBeenCalledWith("unresolved");
});

it.each(["upload","history"])("preserves a concurrent save during %s", async phase => {
  await save();
  const original = rows();
  const concurrent = async () => { await save(120); return page(original); };
  if (phase === "upload") {
    mockUpload.mockImplementationOnce(concurrent);
    mockHistory.mockResolvedValueOnce(page(original));
  } else mockHistory.mockImplementationOnce(concurrent);
  await refresh();
  expect(rows()).toHaveLength(2);
  expect(queue().map((q:any) => q.synced)).toEqual([1,0]);
  expect(publish).toHaveBeenCalledWith("unresolved");
});

it("does not acknowledge a changed queue payload", async () => {
  await save();
  mockHistory.mockImplementationOnce(() => {
    mockDb.exec("UPDATE sync_queue SET data='{}'");
    return page(rows());
  });
  await refresh();
  expect(queue()[0].synced).toBe(0);
  expect(publish).toHaveBeenCalledWith("unresolved");
});

it("pages complete history and orders nullable dates, offsets, microseconds and UUID ties", async () => {
  const all = [row(1,{tested_date:null}),row(2,{created_at:"2026-01-01T09:00:00+10:00"}),
    row(3,{created_at:"2026-01-01T00:00:00.000001Z"}),row(4,{created_at:"2025-12-31T19:00:00.000001-05:00"}),
    row(5,{exercise_name:"deadlift_1rm",tested_date:null}),row(6)];
  mockHistory.mockResolvedValueOnce(page(all.slice(0,2),6)).mockResolvedValueOnce(page(all.slice(2),6));
  await refresh();
  expect(mockHistory.mock.calls[1]).toEqual(["a","id",2,501]);
  expect(rows()).toEqual(all);
  const current = await maxLiftService.getCurrentMaxLifts("a");
  expect(current.map(r=>r.id)).toEqual(expect.arrayContaining([row(4).id,row(5).id]));
  expect(current).toHaveLength(2);
});

it.each(["wrong owner","invalid date","invalid timestamp","incomplete","duplicate","read failure"])(
  "rejects %s history before acknowledgment", async reason => {
    await save();
    const bad = { "wrong owner":{user_id:"b"}, "invalid date":{tested_date:"2026-02-29"},
      "invalid timestamp":{created_at:"2026-01-01"} };
    const response = reason === "incomplete" ? page([],1) : reason === "duplicate" ? page([row(1),row(1)])
      : reason === "read failure" ? {error:"failed"} : page([row(1,bad[reason as keyof typeof bad])]);
    mockHistory.mockResolvedValueOnce(response);
    await refresh();
    expect(rows()).toHaveLength(1);
    expect(queue()[0].synced).toBe(0);
    expect(publish).toHaveBeenCalledWith("failed");
  });

it.each(["session","cache"])("rolls back exact acknowledgment after %s failure", async reason => {
  await save();
  mockHistory.mockResolvedValueOnce(page([row(1),...rows()]));
  if (reason === "session") {
    mockAfterWrite = sql => { if (sql.startsWith("UPDATE sync_queue")) syncService.invalidateUserSync("a"); };
    await expect(refresh()).rejects.toThrow();
  } else {
    mockDb.exec("CREATE TRIGGER fail BEFORE INSERT ON training_max_history BEGIN SELECT RAISE(ABORT,'full'); END");
    await refresh();
    expect(publish).toHaveBeenCalledWith("failed");
  }
  expect(rows()).toHaveLength(1);
  expect(queue()[0].synced).toBe(0);
});

it("discards history arriving after account switch", async () => {
  mockHistory.mockImplementationOnce(() => {
    syncService.setAuthenticatedUser("b");
    return page([row(1)]);
  });
  await expect(refresh()).rejects.toThrow();
  expect(rows()).toEqual([]);
  expect(publish).not.toHaveBeenCalled();
});

it.each([true,false])("publishes committed history on startup (cached profile: %s) and retains it after cache failure", async cached => {
  if (!cached) mockDb.exec("DELETE FROM profiles WHERE id='a'");
  mockHistory.mockResolvedValueOnce(page([row(1)]));
  await mount();
  expect(mockHistory).toHaveBeenCalledTimes(1);
  expect(maxes.exerciseMaxes.squat_1rm.id).toBe(row(1).id);
  mockDb.exec("CREATE TRIGGER fail BEFORE INSERT ON training_max_history BEGIN SELECT RAISE(ABORT,'full'); END");
  mockHistory.mockResolvedValueOnce(page([row(2)]));
  await act(async () => { await sync.refreshWorkouts(); });
  expect(sync.maxStatus).toBe("failed");
  expect(maxes.exerciseMaxes.squat_1rm.id).toBe(row(1).id);
  expect(mockHistory).toHaveBeenCalledTimes(2);
});

it("preserves pending edits across profile recache, offline saves and reconnect until manual refresh", async () => {
  mockOnline = false;
  await mount();
  await act(async () => {
    expect((await maxes.insertMaxLifts("b",{},{})).success).toBe(false);
    expect((await maxes.insertMaxLifts("a",{squat_1rm:88,squat_tested_date:"2026-01-01"},{squat_1rm:true})).success).toBe(true);
  });
  expect(maxes.exerciseMaxes.squat_1rm.one_rep_max).toBe(88);
  mockOnline = true;
  await act(async () => {});
  expect(mockUpload).not.toHaveBeenCalled();
  expect(mockHistory).not.toHaveBeenCalled();
  const before = queue();
  await act(async () => { await sync.refreshWorkouts(); });
  expect(mockProfile).toHaveBeenCalledTimes(1);
  expect(mockDb.prepare("SELECT full_name FROM profiles WHERE id='a'").get().full_name).toBe("Ada");
  expect(queue()).toEqual(before);
  expect(rows()).toHaveLength(1);
  expect(sync.maxStatus).toBe("unresolved");
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(mockHistory).toHaveBeenCalledTimes(1);
});

it("retains legacy nullable dates and verifies equivalent server timestamps without regenerating UUIDs", async () => {
  const legacy = row(7, {tested_date:null, created_at:"2026-01-01T05:30:00.123+05:30"});
  mockDb.prepare("INSERT INTO training_max_history VALUES (?,?,?,?,?,?)").run(...Object.values(legacy));
  await syncService.addToSyncQueue("a","training_max_history",legacy.id,"insert",legacy);
  mockHistory.mockResolvedValueOnce(page([{...legacy, created_at:"2026-01-01T00:00:00.123000Z"}]));
  await refresh();
  expect(mockUpload.mock.calls[0][0]).toEqual([legacy]);
  expect(queue()[0].synced).toBe(1);
  expect(rows()).toEqual([legacy]);
});

it("rolls back a silently altered queue insert", async () => {
  mockDb.exec("CREATE TRIGGER alter_payload AFTER INSERT ON sync_queue BEGIN UPDATE sync_queue SET data='{}' WHERE id=NEW.id; END");
  expect((await save()).success).toBe(false);
  expect(rows()).toEqual([]);
  expect(queue()).toEqual([]);
});

it.each([null, "2026-02-29", "2026-02-01T00:00:00Z"])("requires a valid new tested date (%s)", async date => {
  expect((await maxLiftService.insertMaxLifts("a",{squat_1rm:80,squat_tested_date:date},
    {squat_1rm:true}, () => true)).success).toBe(false);
  expect(queue()).toEqual([]);
});

it("keeps local history on a nonpending UUID conflict and reports it", async () => {
  mockHistory.mockResolvedValueOnce(page([row(1)]));
  await refresh();
  mockHistory.mockResolvedValueOnce(page([row(1,{one_rep_max:220})]));
  await refresh();
  expect(publish).toHaveBeenLastCalledWith("unresolved");
  expect(rows()).toEqual([row(1)]);
  expect(mockUpload).not.toHaveBeenCalled();
});

it("does not retry when the remote count changes between pages", async () => {
  mockHistory.mockResolvedValueOnce(page([row(1)],2)).mockResolvedValueOnce(page([row(2)],3));
  await refresh();
  expect(publish).toHaveBeenCalledWith("failed");
  expect(mockHistory).toHaveBeenCalledTimes(2);
  expect(rows()).toEqual([]);
});
