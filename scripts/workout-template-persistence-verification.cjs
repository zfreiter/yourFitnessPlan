// Shared native/Node SQLite integration scenarios; no remote client or live DB.
module.exports = async function verifyWorkoutTemplatePersistence(deps) {
  let db = deps.db;
  const {service, initialize, ownerId, otherOwnerId, prefix, ConflictError, StoredDataError, record} = deps;
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const oldState = async () => [
    await db.getAllAsync('SELECT * FROM workouts ORDER BY id'),
    await db.getAllAsync('SELECT * FROM sync_queue ORDER BY id'),
    await db.getAllAsync("SELECT * FROM app_meta WHERE key <> 'workout-template-schema-version' ORDER BY key"),
    await db.getAllAsync("SELECT name,sql FROM sqlite_master WHERE name IN ('workouts','workout_exercises','exercise_sets','circuit_rounds','cardio_entries','cardio_intervals','sync_queue') ORDER BY name"),
  ];
  const state = async () => [await db.getAllAsync('SELECT * FROM workout_templates ORDER BY id'), await db.getAllAsync('SELECT * FROM workout_template_outbox ORDER BY id')];
  const rejected = async (run, errorType, before = null) => {
    const snapshot = before || await state();
    let error;
    try { await run(); } catch (caught) { error = caught; }
    assert(error, 'Expected operation to reject');
    if (errorType) assert(error instanceof errorType, `Unexpected rejection type: ${error.name}`);
    assert(same(await state(), snapshot), 'Rejected operation changed template or outbox records');
    return error;
  };
  await db.runAsync('INSERT INTO profiles (id) VALUES (?), (?)', [ownerId, otherOwnerId]);
  await db.runAsync('INSERT INTO workouts (id,user_id,name,type,scheduled_datetime) VALUES (?,?,?,?,?)', [`${prefix}-existing-workout`, ownerId, 'Existing workout must remain', 'strength', '2035-04-07T12:00']);
  await db.runAsync("INSERT INTO sync_queue (user_id,table_name,record_id,operation,data) VALUES (?,'workouts',?,'update','{}')", [ownerId, `${prefix}-existing-workout`]);
  await db.runAsync('INSERT INTO app_meta (key,value) VALUES (?,?)', [`${prefix}-existing-meta`, 'untouched']);
  const beforeUpgrade = await oldState();
  await initialize(db); await initialize(db);
  assert(same(await oldState(), beforeUpgrade), 'Additive initialization changed existing workout schema/data/queue');
  record('additive-idempotent-upgrade-preserves-workouts');
  const content = {version: 1, name: 'Starting workout name', workoutType: 'strength', duration: 30,
    exercises: [{key: 'exercise:1', exercise_id: 'fixture-catalog', exercise_name: 'Fixture exercise', exercise_order: 0, validUnits: ['reps', 'weight'],
      group_key: null, group_type: null, circuit_key: null, round_number: null,
      sets: [{key: 'set:1', set_order: 1, reps: 8, weight: 42.5, is_warmup: 0, is_max: 0}]}], circuit_rounds: [], cardio_entries: []};
  const created = await service.create(ownerId, {id: `${prefix}-main`, name: '  Template library name  ', description: 'Details', content});
  assert(created.revision === 1 && created.name === 'Template library name' && created.content.name === content.name && same(created.content, content), 'Creation metadata/content mismatch');
  assert(same(await service.get(ownerId, created.id), created) && (await service.list(ownerId)).length === 1, 'Owned get/list failed');
  const firstOutbox = await service.listOutbox(ownerId);
  assert(firstOutbox.length === 1 && firstOutbox[0].operation === 'create' && same(firstOutbox[0].envelope.template, created), 'Creation outbox is not a complete immutable snapshot');
  record('create-read-list-and-atomic-outbox');
  const newContent = JSON.parse(JSON.stringify(content)); newContent.exercises[0].sets[0].reps = 17;
  const updated = await service.update(ownerId, created.id, created.revision, {name: 'Updated library name', content: newContent});
  assert(updated.revision === 2 && updated.revisionId !== created.revisionId && updated.content.exercises[0].sets[0].reps === 17, 'Update did not advance its detached revision');
  assert(same((await service.listOutbox(ownerId))[0], firstOutbox[0]), 'Update rewrote an older outbox snapshot');
  newContent.exercises[0].sets[0].reps = 99;
  assert((await service.get(ownerId, created.id)).content.exercises[0].sets[0].reps === 17, 'Caller mutation changed stored content');
  record('update-revisions-and-detached-snapshots');
  await rejected(() => service.update(ownerId, created.id, 1, {name: 'Stale'}), ConflictError);
  await rejected(() => service.delete(ownerId, created.id, 1), ConflictError);
  await rejected(() => service.duplicate(ownerId, created.id, 1), ConflictError);
  record('stale-update-delete-duplicate-roll-back');
  const duplicate = await service.duplicate(ownerId, created.id, updated.revision);
  assert(duplicate.id !== created.id && duplicate.revision === 1 && duplicate.revisionId !== updated.revisionId && same(duplicate.content, updated.content), 'Duplicate was not independent');
  await service.update(ownerId, duplicate.id, 1, {content: {...duplicate.content, name: 'Independent duplicate'}});
  assert((await service.get(ownerId, created.id)).content.name === content.name, 'Editing duplicate changed source');
  record('duplicate-is-independent');
  const foreign = await service.create(otherOwnerId, {id: `${prefix}-foreign`, name: 'Foreign fixture', content});
  assert(await service.get(ownerId, foreign.id) === null, 'Foreign template was readable');
  await rejected(() => service.update(ownerId, foreign.id, 1, {name: 'Denied'}));
  await rejected(() => service.delete(ownerId, foreign.id, 1));
  await rejected(() => service.duplicate(ownerId, foreign.id, 1));
  assert((await service.list(ownerId)).every(row => row.userId === ownerId), 'List crossed accounts');
  assert((await service.listOutbox(ownerId)).every(row => row.userId === ownerId && row.envelope.template.userId === ownerId), 'Outbox crossed accounts');
  record('owner-and-account-isolation');
  const failing = [
    () => service.create(ownerId, {id: `${prefix}-rolled-back`, name: 'Rollback creation', content}),
    () => service.update(ownerId, created.id, 2, {name: 'Rollback update'}),
    () => service.delete(ownerId, created.id, 2),
    () => service.duplicate(ownerId, created.id, 2),
  ];
  await db.execAsync("CREATE TRIGGER fail_template_fixture_outbox BEFORE INSERT ON workout_template_outbox BEGIN SELECT RAISE(ABORT,'template fixture outbox failure'); END");
  try { for (const operation of failing) await rejected(operation); }
  finally { await db.execAsync('DROP TRIGGER fail_template_fixture_outbox'); }
  record('outbox-failure-rolls-back-all-mutations');
  const raw = await db.getFirstAsync('SELECT content_json FROM workout_templates WHERE id=?', [created.id]);
  for (const invalid of ['{corrupt', JSON.stringify({...updated.content, version: 99})]) {
    await db.runAsync('UPDATE workout_templates SET content_json=? WHERE id=? AND user_id=?', [invalid, created.id, ownerId]);
    const before = await state();
    await rejected(() => service.get(ownerId, created.id), StoredDataError, before);
    await rejected(() => service.update(ownerId, created.id, 2, {name: 'Must preserve'}), StoredDataError, before);
  }
  await db.runAsync('UPDATE workout_templates SET content_json=? WHERE id=? AND user_id=?', [raw.content_json, created.id, ownerId]);
  record('corrupt-and-unsupported-content-preserved');
  const deleted = await service.delete(ownerId, created.id, 2);
  assert(deleted.revision === 3 && deleted.deletedAt && await service.get(ownerId, created.id) === null, 'Deletion did not retain a hidden tombstone');
  assert((await service.get(ownerId, created.id, {includeDeleted: true})).deletedAt === deleted.deletedAt, 'Deleted data was destroyed');
  const operations = (await service.listOutbox(ownerId)).filter(row => row.templateId === created.id);
  assert(same(operations.map(row => row.operation), ['create', 'update', 'delete']), 'Deletion removed or rewrote pending history');
  await rejected(() => service.update(ownerId, created.id, deleted.revision, {name: 'Revived'}));
  assert(await service.get(ownerId, duplicate.id), 'Deletion changed a previously copied template');
  record('delete-tombstone-preserves-history-and-copies');
  if (deps.reopen) {
    const count = (await service.listOutbox(ownerId)).length;
    db = await deps.reopen();
    assert((await service.listOutbox(ownerId)).length === count && (await service.get(ownerId, created.id, {includeDeleted: true})).revision === 3, 'Template/outbox did not survive connection restart');
    record('template-and-outbox-survive-reopen');
  }
  assert(same(await oldState(), beforeUpgrade), 'Template operations changed existing workout state or sync_queue');
  return {checks: deps.reopen ? 10 : 9, pendingOperations: (await service.listOutbox(ownerId)).length};
};
