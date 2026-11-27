import { WorkoutRecoveryStore, cloneWorkout, recoveryKey, reconcileRecovery, expectedRecoveryCommit, attemptRecoveryPersistence } from "../workoutRecovery";
import { recoveryFixture } from "@/test-utils/workoutRecoveryFixture";

function memory() {
  const data = new Map<string, string>();
  return {data, getItem: jest.fn(async (key: string) => data.get(key) ?? null), setItem: jest.fn(async (key: string, value: string) => { data.set(key, value); })};
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return {promise, resolve}; }

it.each(["strength", "cardio", "circuit", "open"] as const)("restores a complete %s form after an abrupt restart", async type => {
  const storage = memory(), base = recoveryFixture(type), edited = cloneWorkout(base);
  edited.name = "Unfinished"; edited.exercises.reverse(); edited.exercises.forEach((ex, index) => { ex.exercise_order = index; ex.sets[0].reps = 99; });
  if (type !== "circuit") edited.exercises.forEach(exercise => { exercise.group_type = "compound_set"; });
  edited.cardio_entries[0].intervals[0].notes = "Updated interval";
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!;
  await writer.load(); writer.capture(base, edited); await writer.flush();
  // New store represents a new JS runtime, with no unmount callback.
  const restarted = new WorkoutRecoveryStore(storage).acquire("user", "workout")!;
  const loaded = (await restarted.load())!;
  expect(loaded.values).toEqual(edited);
  expect(reconcileRecovery(loaded, base)).toEqual({values: edited, cleared: false});
  expect(base.name).toBe("Baseline");
});

it("coalesces synchronous snapshots and retains stable IDs and relationships", async () => {
  const storage = memory(), store = new WorkoutRecoveryStore(storage), base = recoveryFixture();
  const writer = store.acquire("user", "workout")!; await writer.load();
  writer.capture(base, {...base, name: "First"}); writer.capture(base, {...base, name: "Newest"});
  await writer.flush();
  expect(storage.setItem).toHaveBeenCalledTimes(1);
  expect(JSON.parse(storage.data.get(writer.key)!).values.exercises).toEqual(base.exercises);
  expect(JSON.parse(storage.data.get(writer.key)!).values.name).toBe("Newest");
});

it("serializes delayed writes and keeps the latest overlapping snapshot", async () => {
  const storage = memory(), gate = deferred(), original = storage.setItem.getMockImplementation()!;
  storage.setItem.mockImplementationOnce(async (...args) => { await gate.promise; await original(...args); });
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!, base = recoveryFixture();
  await writer.load(); writer.capture(base, {...base, name: "Old"}); const first = writer.flush();
  writer.capture(base, {...base, name: "New"}); const second = writer.flush();
  expect(storage.setItem).toHaveBeenCalledTimes(0);
  gate.resolve(); await Promise.all([first, second]);
  expect(JSON.parse(storage.data.get(writer.key)!).values.name).toBe("New");
});

it("never retries an older failed write over a newer accepted snapshot", async () => {
  const storage = memory(), gate = deferred();
  storage.setItem.mockImplementationOnce(async () => { await gate.promise; throw new Error("Old write failed"); });
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!, base = recoveryFixture(); await writer.load();
  writer.capture(base, {...base, name: "Old"}); const old = writer.flush().catch(() => {});
  writer.capture(base, {...base, name: "New"}); const fresh = writer.flush();
  gate.resolve(); await Promise.all([old, fresh]); await writer.flush();
  expect(JSON.parse(storage.data.get(writer.key)!).values.name).toBe("New");
});

it("retains a failed newest snapshot for a later background retry", async () => {
  const storage = memory(); storage.setItem.mockRejectedValueOnce(new Error("Storage full"));
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!, base = recoveryFixture(); await writer.load();
  writer.capture(base, {...base, name: "Protected on retry"}); await expect(writer.flush()).rejects.toThrow("Storage full");
  await writer.flush(); expect(JSON.parse(storage.data.get(writer.key)!).values.name).toBe("Protected on retry");
});

it.each(["{bad", JSON.stringify({version: 2}), JSON.stringify({version: 1, state: "draft", userId: "foreign"})])("preserves corrupt or unsupported raw records: %s", async raw => {
  const storage = memory(), key = recoveryKey("user", "workout"); storage.data.set(key, raw);
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!;
  await expect(writer.load()).rejects.toThrow("preserved");
  writer.capture(recoveryFixture(), {...recoveryFixture(), name: "Do not overwrite"}); await writer.flush();
  expect(storage.data.get(key)).toBe(raw);
});

it("preserves conflicts and rejects foreign child identities", async () => {
  const storage = memory(), base = recoveryFixture(), writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!;
  await writer.load(); writer.capture(base, {...base, name: "Draft"}); await writer.flush();
  expect(reconcileRecovery(writer.record!, {...base, name: "Independent commit"})).toBeNull();
  const wrong = cloneWorkout(base); wrong.exercises[0].sets[0].workout_exercise_id = "foreign";
  expect(() => writer.capture(base, wrong)).toThrow("Invalid workout recovery");
});

it("holds separate user/workout drafts and excludes duplicate mounted writers", async () => {
  const storage = memory(), store = new WorkoutRecoveryStore(storage);
  const a = store.acquire("user", "workout")!, b = store.acquire("user", "other")!, c = store.acquire("other-user", "workout")!;
  expect(store.acquire("user", "workout")).toBeNull();
  for (const [writer, base] of [[a, recoveryFixture()], [b, recoveryFixture("cardio", "other")], [c, recoveryFixture("circuit", "workout", "other-user")]] as const) {
    await writer.load(); writer.capture(base, {...base, name: writer.key}); await writer.flush();
  }
  expect(storage.data.size).toBe(3);
  a.release(); expect(store.acquire("user", "workout")).not.toBeNull();
  a.capture(recoveryFixture(), {...recoveryFixture(), name: "Stale callback"}); await a.flush();
  expect(JSON.parse(storage.data.get(a.key)!).values.name).toBe(a.key);
});

it.each([false, true])("recognizes a crash after commit, acknowledgment persisted=%s", async acknowledged => {
  const storage = memory(), base = recoveryFixture(), submitted = {...base, name: "Committed"};
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!; await writer.load();
  const token = await writer.submit(base, submitted);
  const committed = expectedRecoveryCommit(base, submitted);
  if (acknowledged) await writer.acknowledged(token, committed, base, submitted);
  const restarted = new WorkoutRecoveryStore(storage).acquire("user", "workout")!, record = (await restarted.load())!;
  expect(reconcileRecovery(record, committed)).toEqual({values: committed, cleared: true});
});

it("preserves edits made while saving and reconciles a committed reload failure", async () => {
  const storage = memory(), base = recoveryFixture(), submitted = {...base, name: "Submitted"};
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!; await writer.load();
  const token = await writer.submit(base, submitted), latest = {...submitted, description: "Newer unsaved edit"};
  writer.capture(base, latest); await writer.acknowledged(token, null, base, latest);
  const record = (await new WorkoutRecoveryStore(storage).acquire("user", "workout")!.load())!;
  expect(reconcileRecovery(record, expectedRecoveryCommit(base, submitted))).toEqual({values: latest, cleared: false});
  expect(reconcileRecovery(record, {...base, name: "Unexpected independent version"})).toBeNull();
});

it("restores a failed or never-issued save against the unchanged baseline", async () => {
  const storage = memory(), base = recoveryFixture(), submitted = {...base, name: "Failed save"};
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!; await writer.load(); await writer.submit(base, submitted);
  expect(reconcileRecovery(writer.record!, base)).toEqual({values: submitted, cleared: false});
});

it("writes discard after in-flight writes and rejects delayed old-generation callbacks", async () => {
  const storage = memory(), gate = deferred(), original = storage.setItem.getMockImplementation()!;
  storage.setItem.mockImplementationOnce(async (...args) => { await gate.promise; await original(...args); });
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!, base = recoveryFixture(); await writer.load();
  const oldGeneration = writer.generation; writer.capture(base, {...base, name: "Delayed"}); const saving = writer.flush();
  const discard = writer.discard(); gate.resolve(); await Promise.all([saving, discard]); writer.resume();
  writer.capture(base, {...base, name: "Delayed callback"}, oldGeneration); await writer.flush();
  expect(JSON.parse(storage.data.get(writer.key)!).state).toBe("cleared");
  expect(await new WorkoutRecoveryStore(storage).acquire("user", "workout")!.load()).toBeNull();
});

it("keeps discard failed until a tombstone is durably written", async () => {
  const storage = memory(), base = recoveryFixture(), writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!; await writer.load();
  writer.capture(base, {...base, name: "Keep"}); await writer.flush(); const raw = storage.data.get(writer.key);
  storage.setItem.mockRejectedValueOnce(new Error("Disk full")); await expect(writer.discard()).rejects.toThrow("Disk full");
  expect(storage.data.get(writer.key)).toBe(raw); expect(writer.blocked).toBe(true);
  await writer.discard(); expect(JSON.parse(storage.data.get(writer.key)!).state).toBe("cleared");
});

it("bounds stalled backup attempts without canceling or reordering native storage", async () => {
  jest.useFakeTimers();
  try {
    const gate = deferred();
    const attempt = attemptRecoveryPersistence(gate.promise, 750);
    const rejected = expect(attempt).rejects.toThrow("timed out");
    await jest.advanceTimersByTimeAsync(750); await rejected;
    gate.resolve(); await gate.promise;
  } finally { jest.useRealTimers(); }
});
