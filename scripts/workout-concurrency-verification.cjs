// Shared scenario driver: Android supplies real production services and native
// SQLite. Jest exercises the same assertions against production SQL in Node.
module.exports = async function verifyWorkoutConcurrency(deps) {
  const {workouts, buildWorkoutChanges, WorkoutConflictError, db, ownerId, otherOwnerId,
    fixture, checkAccount, observe, record} = deps;
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const clone = value => JSON.parse(JSON.stringify(value));
  const queue = () => db.getAllAsync('SELECT * FROM sync_queue ORDER BY id');
  const allState = async () => {
    const state = [];
    for (const table of ['workouts', 'workout_exercises', 'exercise_sets', 'circuit_rounds', 'cardio_entries', 'cardio_intervals', 'sync_queue', 'sync_upload_lifecycle', 'app_meta']) {
      state.push(await db.getAllAsync(`SELECT * FROM ${table} ORDER BY rowid`));
    }
    return JSON.stringify(state);
  };
  const create = async (id, owner = ownerId) => {
    await checkAccount();
    const initial = fixture(id, owner);
    const result = await workouts.insertWorkout(initial, owner);
    assert(result.success && result.data && !result.reloadError, `Fixture creation failed: ${result.error || result.reloadError}`);
    return initial;
  };
  const submit = (baseline, edited, owner = ownerId) => workouts.updateWorkout(owner, baseline.id, buildWorkoutChanges(baseline, edited), baseline);
  async function rejectedWithoutWrites(run, typed) {
    const before = await allState(), beforeThrows = observe().conflicts;
    const result = await run();
    assert(!result.success && !result.reloadError, 'Rejected operation reported committed success');
    if (typed) {
      assert(result.conflict instanceof WorkoutConflictError && result.conflict.code === 'WORKOUT_CONFLICT', 'Stale update did not return the typed conflict');
      assert(observe().conflicts === beforeThrows + 1 && observe().lastConflict === result.conflict,
        'The production transaction did not throw and rethrow the exact typed conflict');
    } else {
      assert(!result.conflict && /owned|owner|belong|not found/i.test(result.error || ''), 'Ownership rejection did not come from production ownership validation');
    }
    assert(!await db.isInTransactionAsync(), 'Rejected transaction remained active');
    assert(await allState() === before, 'Rejected update changed domain, lifecycle, metadata, or sync queue records');
    await checkAccount();
    return result;
  }

  const base = await create('parent');
  // Read exactly one canonical baseline. Both independent payloads derive from it.
  const baseline = await workouts.getWorkoutById(ownerId, base.id);
  const first = {...clone(baseline), name: 'First committed parent update'};
  const stale = {...clone(baseline), name: 'STALE parent update must never persist'};
  const beforeFirst = await queue();
  assert((await submit(baseline, first)).success, 'First parent update failed');
  const afterFirst = await queue();
  assert(afterFirst.length === beforeFirst.length + 1, 'First parent update did not queue exactly one operation');
  await rejectedWithoutWrites(() => submit(baseline, stale), true);
  const persisted = await workouts.getWorkoutById(ownerId, base.id);
  assert(persisted.name === first.name && JSON.stringify(await queue()) === JSON.stringify(afterFirst), 'Stale parent update overwrote the committed value or added queue entries');
  record('parent-stale-baseline-throws-and-rolls-back', {queueBeforeRejected: afterFirst.length, queueAfterRejected: (await queue()).length});

  const child = await create('child');
  const childBaseline = await workouts.getWorkoutById(ownerId, child.id);
  const firstChild = clone(childBaseline), staleChild = clone(childBaseline);
  firstChild.exercises[0].sets[0].reps = 17;
  firstChild.exercises[0].sets[0].weight = 41.25;
  staleChild.exercises[0].sets[0].reps = 99;
  staleChild.exercises[0].sets[0].weight = 999;
  const beforeChild = await queue();
  assert((await submit(childBaseline, firstChild)).success, 'First child-only update failed');
  const afterChild = await queue();
  assert(afterChild.length === beforeChild.length + 1 && afterChild[afterChild.length - 1].table_name === 'exercise_sets', 'Child-only update did not queue exactly one set operation');
  await rejectedWithoutWrites(() => submit(childBaseline, staleChild), true);
  const childSaved = await workouts.getWorkoutById(ownerId, child.id);
  assert(childSaved.name === childBaseline.name && childSaved.exercises[0].sets[0].reps === 17 && childSaved.exercises[0].sets[0].weight === 41.25,
    'Child-only conflict lost the first committed set or changed the workout parent');
  record('child-only-stale-baseline-throws-and-rolls-back', {queueBeforeRejected: afterChild.length, queueAfterRejected: (await queue()).length});

  const foreign = await create('foreign', otherOwnerId);
  const foreignBaseline = await workouts.getWorkoutById(otherOwnerId, foreign.id);
  await rejectedWithoutWrites(() => submit(foreignBaseline, {...clone(foreignBaseline), name: 'Unauthorized parent'}, ownerId), false);
  assert(await workouts.getWorkoutById(ownerId, foreign.id) === null, 'Foreign workout was readable by the authenticated fixture principal');
  record('foreign-workout-ownership-rejected-without-writes');
  const ownBaseline = await workouts.getWorkoutById(ownerId, base.id);
  const mixedChanges = buildWorkoutChanges(ownBaseline, {...clone(ownBaseline), name: 'Mixed ownership must roll back'});
  mixedChanges.setsToUpdate = [{...foreignBaseline.exercises[0].sets[0], reps: 999}];
  await rejectedWithoutWrites(() => workouts.updateWorkout(ownerId, ownBaseline.id, mixedChanges, ownBaseline), false);
  record('foreign-child-ownership-rejected-without-writes');

  // A legitimate change to a separate owner/workout must not invalidate ours.
  assert((await submit(foreignBaseline, {...clone(foreignBaseline), name: 'Foreign principal legitimate update'}, otherOwnerId)).success, 'Foreign fixture principal could not save its own workout');
  assert((await submit(ownBaseline, {...clone(ownBaseline), description: 'Independent account does not conflict'})).success, 'Another account/workout caused a false conflict');
  assert((await workouts.getWorkoutById(otherOwnerId, foreign.id)).name === 'Foreign principal legitimate update', 'Own save altered the foreign workout');
  record('separate-account-and-workout-baselines-isolated');
  await checkAccount();
  return {parentWorkoutId: base.id, childWorkoutId: child.id, queueCount: (await queue()).length};
};
