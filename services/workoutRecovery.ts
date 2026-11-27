import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Workout } from "@/types/interfaces/types";
import { workoutBaselineSnapshot } from "@/utils/workoutBaseline";
import { buildWorkoutChanges, hasWorkoutChanges } from "@/utils/workoutChangeUtils";
import { normalizeExerciseOrder, buildExerciseMovementBlocks } from "@/utils/exerciseOrdering";
import { serializeScheduledDate } from "@/utils/scheduledDate";

export type RecoveryStorage = Pick<typeof AsyncStorage, "getItem" | "setItem">;
export type RecoverySubmission = { revision: number; values: Workout; committed: boolean; saved?: Workout };
export type RecoveryRecord = {
  version: 1; state: "draft"; userId: string; workoutId: string;
  revision: number; updatedAt: string; baseline: Workout; values: Workout;
  submission?: RecoverySubmission;
};
type ClearedRecord = Pick<RecoveryRecord, "version" | "userId" | "workoutId" | "revision" | "updatedAt"> & {state: "cleared"};
type Slot = { owner: object | null; tail: Promise<void>; listeners: Set<() => void> };
export const recoveryKey = (userId: string, workoutId: string) => `workout-recovery:v1:${userId}:${workoutId}`;
export const cloneWorkout = (value: Workout): Workout => JSON.parse(JSON.stringify(value));
export const sameWorkout = (a: Workout, b: Workout) => workoutBaselineSnapshot(a) === workoutBaselineSnapshot(b);
export const meaningfulWorkoutChanges = (a: Workout, b: Workout) => hasWorkoutChanges(buildWorkoutChanges(a, b));

/** Local backup must not indefinitely hold an explicit SQLite save hostage. */
export async function attemptRecoveryPersistence<T>(task: Promise<T>, timeoutMs = 750): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Local workout recovery timed out")), timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Validate untrusted local JSON before it can enter RHF or build changes. */
export function validateRecoveryWorkout(value: unknown, userId: string, workoutId: string): asserts value is Workout {
  const w = value as Workout;
  const assert = (condition: unknown) => { if (!condition) throw new Error("Invalid workout recovery data"); };
  const id = (value: unknown) => typeof value === "string" && value.length > 0;
  const numeric = (row: object, keys: string[]) => keys.forEach(key => {
    const value = (row as Record<string, unknown>)[key];
    assert(value == null || (typeof value === "number" && Number.isFinite(value)));
  });
  const strings = (row: object, keys: string[]) => keys.forEach(key => {
    const value = (row as Record<string, unknown>)[key]; assert(value == null || typeof value === "string");
  });
  const unique = (rows: {id: string}[]) => {
    assert(Array.isArray(rows));
    const ids = new Set<string>();
    rows.forEach(row => { assert(row && id(row.id) && !ids.has(row.id)); ids.add(row.id); });
  };
  assert(w && w.id === workoutId && w.user_id === userId && typeof w.name === "string" && typeof w.scheduled_datetime === "string");
  assert(["strength", "cardio", "circuit", "open"].includes(w.workoutType));
  assert(w.is_completed === 0 || w.is_completed === 1);
  strings(w, ["description", "perceived_effort", "completed_at"]);
  numeric(w, ["duration", "is_completed"]);
  unique(w.exercises); unique(w.cardio_entries); unique(w.circuit_rounds);
  const setIds = new Set<string>(), intervalIds = new Set<string>();
  w.exercises.forEach(exercise => {
    assert(exercise.workout_id === workoutId && typeof exercise.exercise_name === "string" && Array.isArray(exercise.validUnits));
    assert(exercise.validUnits.every(unit => ["reps", "weight", "time", "distance"].includes(unit)));
    assert(Number.isInteger(exercise.exercise_order));
    for (const list of [exercise.musclesTargeted, exercise.equipment]) assert(list == null || (Array.isArray(list) && list.every(item => typeof item === "string")));
    strings(exercise, ["exercise_id", "description", "group_id", "group_type", "circuit_id"]);
    numeric(exercise, ["exercise_order", "round_number"]); unique(exercise.sets);
    exercise.sets.forEach(set => {
      assert(set.workout_exercise_id === exercise.id && !setIds.has(set.id)); setIds.add(set.id);
      assert(Number.isInteger(set.set_order) && [0, 1].includes(set.is_warmup) && [0, 1].includes(set.is_max));
      numeric(set, ["reps", "weight", "time", "distance", "is_warmup", "is_max", "set_order"]);
    });
  });
  w.circuit_rounds.forEach(round => {
    assert(round.workout_id === workoutId); numeric(round, ["round_number", "rest_after_round"]); strings(round, ["notes"]);
  });
  w.cardio_entries.forEach(entry => {
    assert(entry.workout_id === workoutId && ["run", "sprint", "bike", "row", "swim", "jump_rope", "hike", "walk"].includes(entry.activity));
    assert(Number.isInteger(entry.entry_order) && [0, 1].includes(entry.is_finisher));
    assert(["simple", "intervals"].includes(entry.mode));
    numeric(entry, ["duration", "distance", "calories", "heart_rate_avg", "is_finisher", "entry_order"]); strings(entry, ["notes", "heart_rate_zone"]);
    unique(entry.intervals);
    entry.intervals.forEach(interval => {
      assert(interval.cardio_entry_id === entry.id && !intervalIds.has(interval.id)); intervalIds.add(interval.id);
      assert(Number.isInteger(interval.interval_order));
      numeric(interval, ["interval_order", "work_duration", "rest_duration", "distance", "calories"]); strings(interval, ["notes"]);
    });
  });
  workoutBaselineSnapshot(w);
}

function validateRelationships(baseline: Workout, values: Workout) {
  try {
    buildExerciseMovementBlocks(values.exercises);
    const rounds = new Map(values.circuit_rounds.map(round => [round.id, round]));
    for (const exercise of values.exercises) if (exercise.group_type === "circuit" && rounds.get(exercise.circuit_id!)?.round_number !== exercise.round_number) throw new Error("Incomplete circuit edit");
  } catch (error) {
    const relationships = (w: Workout) => JSON.stringify([w.exercises.map(e => [e.id, e.group_id, e.group_type, e.circuit_id, e.round_number]), w.circuit_rounds.map(round => [round.id, round.round_number])]);
    if (relationships(baseline) !== relationships(values)) throw error;
  }
}

// Only known persistence normalizations are allowed when recognizing a submitted
// save after a crash. Anything else is retained as a conflict, never guessed.
export function expectedRecoveryCommit(baseline: Workout, submitted: Workout): Workout {
  const next = cloneWorkout(submitted), changes = buildWorkoutChanges(baseline, next);
  if (changes.workout?.name !== undefined) next.name = next.name.trim();
  if (changes.workout?.description !== undefined) next.description = next.description?.trim() ?? "";
  else next.description = baseline.description;
  if (changes.workout?.scheduled_datetime !== undefined) next.scheduled_datetime = serializeScheduledDate(next.scheduled_datetime);
  else next.scheduled_datetime = baseline.scheduled_datetime;
  if (changes.exercisesToInsert.length || changes.exercisesToUpdate.length || changes.exerciseIdsToDelete.length || changes.circuitRoundsToInsert.length || changes.circuitRoundsToUpdate.length || changes.circuitRoundIdsToDelete.length) {
    next.exercises = normalizeExerciseOrder(next.exercises);
  }
  next.exercises = next.exercises.map(exercise => ({...exercise,
    musclesTargeted: exercise.musclesTargeted ?? [], equipment: exercise.equipment ?? [],
    sets: [...exercise.sets].sort((a, b) => a.set_order - b.set_order),
  }));
  const insertedRounds = new Set(changes.circuitRoundsToInsert.map(round => round.id));
  next.circuit_rounds = next.circuit_rounds.map(round => insertedRounds.has(round.id) ? {...round, notes: round.notes ?? ""} : round).sort((a, b) => a.round_number - b.round_number);
  next.cardio_entries = next.cardio_entries.map(entry => ({...entry, intervals: [...entry.intervals].sort((a, b) => a.interval_order - b.interval_order)})).sort((a, b) => a.entry_order - b.entry_order);
  return next;
}

export function reconcileRecovery(record: RecoveryRecord, committed: Workout): { values: Workout; cleared: boolean } | null {
  if (record.submission) {
    const submitted = record.submission;
    if (matchesRecoveryCommit(record.baseline, submitted.values, committed)) {
      return {values: sameWorkout(record.values, submitted.values) ? committed : record.values, cleared: sameWorkout(record.values, submitted.values)};
    }
    // An acknowledged commit can never be retried using its old baseline.
    if (submitted.committed) return null;
  }
  return sameWorkout(record.baseline, committed) ? {values: record.values, cleared: !meaningfulWorkoutChanges(committed, record.values)} : null;
}

export function matchesRecoveryCommit(baseline: Workout, submitted: Workout, committed: Workout) {
  return sameWorkout(expectedRecoveryCommit(baseline, submitted), {...committed,
    exercises: committed.exercises.map(exercise => ({...exercise, musclesTargeted: exercise.musclesTargeted ?? [], equipment: exercise.equipment ?? []})),
  });
}

export class WorkoutRecoveryStore {
  private slots = new Map<string, Slot>();
  constructor(readonly storage: RecoveryStorage) {}
  acquire(userId: string, workoutId: string): WorkoutRecoveryWriter | null {
    const key = recoveryKey(userId, workoutId);
    const slot = this.slots.get(key) ?? {owner: null, tail: Promise.resolve(), listeners: new Set<() => void>()};
    this.slots.set(key, slot);
    if (slot.owner) return null;
    const owner = {}; slot.owner = owner;
    return new WorkoutRecoveryWriter(this.storage, key, slot, owner, userId, workoutId);
  }
  whenAvailable(userId: string, workoutId: string, listener: () => void) {
    const slot = this.slots.get(recoveryKey(userId, workoutId));
    if (!slot) return () => {};
    slot.listeners.add(listener);
    if (!slot.owner) void Promise.resolve().then(listener);
    return () => { slot.listeners.delete(listener); };
  }
  async idle() { await Promise.resolve(); await Promise.all([...this.slots.values()].map(slot => slot.tail)); }
}

/** One accepted write queue per key, including across unmount/remount. */
export class WorkoutRecoveryWriter {
  revision = 0;
  generation = 0;
  record: RecoveryRecord | undefined;
  blocked = false;
  error: Error | null = null;
  onStorageError?: (error: Error) => void;
  onStorageSuccess?: () => void;
  private pending: {generation: number; value: RecoveryRecord | ClearedRecord} | null = null;
  private scheduled = false;
  private closed = false;
  private holds = 0;
  private lastSnapshot = "";
  private latestStagedRevision = 0;
  constructor(private storage: RecoveryStorage, readonly key: string, private slot: Slot, private owner: object,
    readonly userId: string, readonly workoutId: string) {}
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.slot.tail.then(task);
    this.slot.tail = result.then(() => {}, () => {});
    return result;
  }
  async load(): Promise<RecoveryRecord | null> {
    const raw = await this.serial(() => this.storage.getItem(this.key));
    if (this.closed) return null;
    if (!raw) return null;
    try {
      const record = JSON.parse(raw);
      if (record.version !== 1 || record.userId !== this.userId || record.workoutId !== this.workoutId ||
        !Number.isSafeInteger(record.revision) || record.revision < 0 || !Number.isFinite(Date.parse(record.updatedAt))) throw new Error();
      this.revision = record.revision;
      if (record.state === "cleared") return null;
      if (record.state !== "draft") throw new Error();
      validateRecoveryWorkout(record.baseline, this.userId, this.workoutId);
      validateRecoveryWorkout(record.values, this.userId, this.workoutId);
      validateRelationships(record.baseline, record.values);
      if (record.submission) {
        if (!Number.isSafeInteger(record.submission.revision) || record.submission.revision < 0 || record.submission.revision > record.revision || typeof record.submission.committed !== "boolean") throw new Error();
        validateRecoveryWorkout(record.submission.values, this.userId, this.workoutId);
        if (record.submission.saved) validateRecoveryWorkout(record.submission.saved, this.userId, this.workoutId);
      }
      this.record = record;
      return record;
    } catch {
      this.blocked = true;
      throw new Error("Stored workout progress is invalid or from an unsupported version. It has been preserved.");
    }
  }
  private header() { return {version: 1 as const, userId: this.userId, workoutId: this.workoutId, revision: ++this.revision, updatedAt: new Date().toISOString()}; }
  private stage(value: RecoveryRecord | ClearedRecord) {
    if (this.closed || this.blocked) return;
    this.latestStagedRevision = value.revision;
    this.pending = {generation: this.generation, value};
    if (this.scheduled) return;
    this.scheduled = true;
    void Promise.resolve().then(() => { this.scheduled = false; void this.flush().catch(() => {}); });
  }
  capture(baseline: Workout, values: Workout, generation = this.generation) {
    if (this.closed || this.blocked || generation !== this.generation) return;
    validateRecoveryWorkout(values, this.userId, this.workoutId);
    // Coalescing normally removes grouped intermediate states. Reject any
    // remaining partial relationship change; allow unchanged legacy relations.
    validateRelationships(baseline, values);
    const snapshot = workoutBaselineSnapshot(values);
    if (snapshot === this.lastSnapshot) return;
    this.lastSnapshot = snapshot;
    if (!this.record?.submission && !meaningfulWorkoutChanges(baseline, values)) {
      if (this.record) { this.record = undefined; this.stage({...this.header(), state: "cleared"}); }
      return;
    }
    this.record = {...this.header(), state: "draft", baseline: cloneWorkout(baseline), values: cloneWorkout(values), submission: this.record?.submission};
    this.stage(this.record);
  }
  async flush() {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      try {
        await this.serial(async () => {
          if (pending.generation !== this.generation) return;
          await this.storage.setItem(this.key, JSON.stringify(pending.value));
        });
        this.error = null;
        this.onStorageSuccess?.();
      } catch (error) {
        this.error = error instanceof Error ? error : new Error("Local workout recovery failed");
        this.onStorageError?.(this.error);
        // Retain the newest failed snapshot for a later retry/background flush.
        if (!this.pending && pending.generation === this.generation && pending.value.revision === this.latestStagedRevision) this.pending = pending;
        throw this.error;
      }
    } else await this.slot.tail;
  }
  async submit(baseline: Workout, values: Workout): Promise<RecoverySubmission> {
    this.capture(baseline, values);
    const submission: RecoverySubmission = {revision: this.revision, values: cloneWorkout(values), committed: false};
    if (this.record && !this.blocked) {
      this.record = {...this.record, ...this.header(), submission};
      this.stage(this.record);
      await this.flush();
    }
    return submission;
  }
  async acknowledged(submission: RecoverySubmission, saved: Workout | null, baseline: Workout, values: Workout) {
    if (this.closed || this.blocked) return;
    this.record = {...this.header(), state: "draft", baseline: cloneWorkout(baseline), values: cloneWorkout(values),
      submission: {...submission, committed: true, ...(saved ? {saved: cloneWorkout(saved)} : {})}};
    this.stage(this.record);
    await this.flush();
  }
  async settled(baseline: Workout, values: Workout) {
    if (this.closed || this.blocked) return;
    this.record = undefined; this.lastSnapshot = "";
    if (meaningfulWorkoutChanges(baseline, values)) this.capture(baseline, values);
    else { this.stage({...this.header(), state: "cleared"}); await this.flush(); }
  }
  async discard() {
    if (this.closed) throw new Error("Workout editor changed");
    this.generation++; this.pending = null;
    const value: ClearedRecord = {...this.header(), state: "cleared"};
    // Do not unblock capture until this tombstone is durable and RHF is reset.
    this.blocked = true;
    await this.serial(() => this.storage.setItem(this.key, JSON.stringify(value)));
    this.record = undefined; this.lastSnapshot = ""; this.error = null;
  }
  resume() { this.blocked = false; }
  private releaseOwner() {
    if (this.slot.owner !== this.owner) return;
    this.slot.owner = null;
    this.slot.listeners.forEach(listener => { void Promise.resolve().then(listener); });
  }
  hold() { this.holds++; return () => { this.holds--; if (this.closed && !this.holds) this.releaseOwner(); }; }
  release() {
    void this.flush().catch(() => {});
    this.closed = true;
    if (!this.holds) this.releaseOwner();
  }
}

export const workoutRecoveryStore = new WorkoutRecoveryStore(AsyncStorage);
