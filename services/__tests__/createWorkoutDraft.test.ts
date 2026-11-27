import {CreateWorkoutDraftStore, createWorkoutDraftKey} from "../createWorkoutDraft";
import {recoveryFixture} from "@/test-utils/workoutRecoveryFixture";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return {promise, resolve};
}

function storageFixture() {
  const records = new Map<string, string>();
  const storage = {
    getItem: jest.fn(async (key: string) => records.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => { records.set(key, value); }),
  };
  return {storage, records};
}

it("serializes discard after an in-flight write and drops queued work from before the tombstone", async () => {
  const {storage, records} = storageFixture();
  const store = new CreateWorkoutDraftStore(storage);
  const writer = store.open("owner", () => true);
  const started = deferred(), finish = deferred();
  storage.setItem.mockImplementationOnce(async (key, value) => {
    started.resolve();
    await finish.promise;
    records.set(key, value);
  });
  const first = writer.write(recoveryFixture());
  await started.promise;
  const queued = writer.write({...recoveryFixture(), name: "Superseded"});
  const discarded = writer.write(null);
  const reopened = store.open("owner", () => true).load();
  await writer.write({...recoveryFixture(), name: "Stale callback"});
  finish.resolve();
  await Promise.all([first, queued, discarded]);
  expect(storage.setItem).toHaveBeenCalledTimes(2);
  expect(await reopened).toBeNull();
  expect(JSON.parse(records.get(createWorkoutDraftKey("owner"))!)).toEqual({version: 1, ownerId: "owner", state: "cleared"});
});

it("drops queued writes and cleanup from an old session while preserving the accepted write under its account", async () => {
  const {storage, records} = storageFixture();
  const store = new CreateWorkoutDraftStore(storage);
  let current = "owner";
  const writer = store.open("owner", () => current === "owner");
  const started = deferred(), finish = deferred();
  storage.setItem.mockImplementationOnce(async (key, value) => {
    started.resolve();
    await finish.promise;
    records.set(key, value);
  });
  const first = writer.write(recoveryFixture());
  await started.promise;
  const queued = writer.write({...recoveryFixture(), name: "Stale queued value"});
  current = "other";
  const other = store.open("other", () => current === "other");
  expect(await other.load()).toBeNull();
  await other.write({...recoveryFixture(), name: "Other account"});
  await writer.write(null);
  finish.resolve();
  await Promise.all([first, queued]);
  expect((await other.load())?.name).toBe("Other account");
  expect(JSON.parse(records.get(createWorkoutDraftKey("owner"))!).values.name).toBe("Baseline");
  expect(storage.setItem).toHaveBeenCalledTimes(2);
});

it("reads a draft after store recreation without retaining fields outside the form schema", async () => {
  const {storage, records} = storageFixture();
  const store = new CreateWorkoutDraftStore(storage);
  const values = {...recoveryFixture(), session: {access_token: "sensitive"}};
  await store.open("owner", () => true).write(values);
  expect(records.get(createWorkoutDraftKey("owner"))).not.toContain("sensitive");
  const restarted = new CreateWorkoutDraftStore(storage);
  const {user_id, session, ...form} = values;
  expect(JSON.parse(JSON.stringify(await restarted.open("owner", () => true).load()))).toEqual(form);
});
