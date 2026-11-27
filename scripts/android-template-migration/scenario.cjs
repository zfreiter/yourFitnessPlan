const v1 = require('./legacy-v1.cjs');
const v2 = require('./legacy-v2.cjs');
const content = require('../../docs/stage-4b-workout-template-fixtures.json')[0].template.content;

const marker = 'workout-template-schema-version';
const time = '2030-01-01T00:00:00.000Z';
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const owner = id(1);
const prefix = 'stage-4d1-native-';
const filenamePattern = /^stage-4d1-native-[a-f0-9]{32}-v[12]\.db$/;

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(label);
}

async function seed(db, version) {
  await db.execAsync('PRAGMA foreign_keys=ON; CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE profiles (id TEXT PRIMARY KEY NOT NULL);');
  await (version === 1 ? v1 : v2)(db);
  await db.runAsync('INSERT INTO profiles (id) VALUES (?)', [owner]);

  // All identities, timestamps, states, and receipts below are synthetic.
  const rows = [
    {key: 10, operation: 'create', state: version === 1 ? 'pending' : 'acknowledged', attempts: version === 1 ? 0 : 2},
    {key: 20, operation: 'delete', state: 'pending', attempts: 0},
    {key: 30, operation: 'create', state: 'in_flight', attempts: 1},
    ...(version === 2 ? [
      {key: 40, operation: 'create', state: 'acknowledged', attempts: 1},
      {key: 50, operation: 'create', state: 'in_flight', attempts: 1},
    ] : []),
  ];
  for (const {key, operation, state, attempts} of rows) {
    const deleted = operation === 'delete';
    const template = {
      id: id(key), userId: owner, name: 'Synthetic template ' + key, description: null,
      workoutType: 'strength', payloadVersion: 1, content, revision: deleted ? 2 : 1,
      revisionId: id(key + 1), serverRevision: state === 'acknowledged' ? 1 : null,
      createdAt: time, updatedAt: time, deletedAt: deleted ? time : null,
    };
    await db.runAsync(`INSERT INTO workout_templates (id,user_id,name,description,workout_type,payload_version,
      content_json,revision,revision_id,server_revision,created_at,updated_at,deleted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
      template.id, owner, template.name, null, 'strength', 1, JSON.stringify(content), template.revision,
      template.revisionId, template.serverRevision, time, time, template.deletedAt,
    ]);
    const insertMutation = async (mutationId, op, snapshot, mutationState, count) => {
      const baseRevision = snapshot.revision - 1;
      await db.runAsync(`INSERT INTO workout_template_outbox (mutation_id,user_id,template_id,operation,base_revision,
        revision,revision_id,envelope_version,snapshot_json,state,attempt_count,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [
        mutationId, owner, template.id, op, baseRevision, snapshot.revision, snapshot.revisionId, 1,
        JSON.stringify({version: 1, mutationId, operation: op, baseRevision, template: snapshot}), mutationState, count, time,
      ]);
    };
    if (deleted) {
      await insertMutation(id(key + 3), 'create', {
        ...template, revision: 1, revisionId: id(key + 4), deletedAt: null,
      }, 'pending', 0);
    }
    const mutationId = id(key + 2);
    await insertMutation(mutationId, operation, template, state, attempts);
    if (version === 1 || state === 'pending') continue;

    const request = {
      p_expected_owner: owner, p_mutation_id: mutationId, p_template_id: template.id, p_operation: operation,
      p_expected_server_revision: 0, p_expected_predecessor_id: null, p_revision_id: template.revisionId,
      p_document: {name: template.name, description: null, content},
    };
    const receipt = {
      version: 1, owner_id: owner, template_id: template.id, mutation_id: mutationId, operation,
      accepted_revision_id: template.revisionId, server_revision: 1, accepted_at: time, replayed: true,
    };
    // Row 50 has matching evidence but was never acknowledged. Row 30 has only a frozen request.
    const receiptJson = key === 40 ? '{malformed' : key === 30 ? null : JSON.stringify(receipt);
    await db.runAsync('INSERT INTO workout_template_uploads VALUES (?,?,?,?,?)',
      [mutationId, JSON.stringify(request), receiptJson, receiptJson === null ? null : 1, null]);
  }
}

async function snapshot(db, uploads) {
  const templates = await db.getAllAsync('SELECT * FROM workout_templates ORDER BY id');
  const outbox = await db.getAllAsync('SELECT * FROM workout_template_outbox ORDER BY id');
  const uploadRows = uploads ? await db.getAllAsync('SELECT * FROM workout_template_uploads ORDER BY mutation_id') : [];
  return {templates, outbox, uploadRows};
}

async function schemaVersion(db) {
  return (await db.getFirstAsync('SELECT value FROM app_meta WHERE key=?', [marker])).value;
}

async function runScenario(db, version, initialize) {
  await seed(db, version);
  equal(await schemaVersion(db), String(version), 'Legacy marker mismatch');
  const before = await snapshot(db, version === 2);
  const schema = () => db.getAllAsync("SELECT type,name,sql FROM sqlite_master WHERE name LIKE 'workout_template%' ORDER BY name");
  const beforeSchema = await schema();
  if (before.outbox.some(row => 'base_revision_id' in row)) throw new Error('Legacy fixture already has a predecessor column');

  await db.execAsync(`CREATE TRIGGER stage_4d1_fail_marker BEFORE UPDATE ON app_meta
    WHEN NEW.key='workout-template-schema-version' BEGIN SELECT RAISE(ABORT, 'stage-4d1 rollback probe'); END;`);
  let rolledBack = false;
  try { await initialize(db); }
  catch (error) { rolledBack = String(error).includes('stage-4d1 rollback probe'); }
  equal(rolledBack, true, 'Expected marker write to fail');
  equal(await schemaVersion(db), String(version), 'Rollback changed the marker');
  equal(await schema(), beforeSchema, 'Rollback changed the schema');
  equal(await snapshot(db, version === 2), before, 'Rollback changed existing records');
  await db.execAsync('DROP TRIGGER stage_4d1_fail_marker');

  const baselines = () => db.getAllAsync('SELECT * FROM workout_template_baselines ORDER BY user_id,template_id');
  const conflicts = () => db.getAllAsync('SELECT * FROM workout_template_remote_conflicts');
  const expectedBaselines = version === 1 ? [] : [{
    user_id: owner, template_id: id(10), local_revision: 1, local_revision_id: id(11),
    server_revision: 1, accepted_revision_id: id(11), source: 'upload',
  }];
  await initialize(db);
  equal(await schemaVersion(db), '3', 'Migration did not advance the marker');
  const upgraded = await snapshot(db, true);
  equal(upgraded.templates, before.templates, 'Template rows or tombstones changed');
  equal(upgraded.outbox, before.outbox.map(row => ({...row, base_revision_id: null})), 'Outbox rows or states changed');
  equal(upgraded.uploadRows, before.uploadRows, 'Frozen request or receipt text changed');
  equal(await baselines(), expectedBaselines, 'Accepted baselines did not match valid acknowledged evidence');
  equal(await conflicts(), [], 'Unexpected remote conflict evidence');
  const upgradedSchema = await schema();

  await initialize(db);
  equal(await schemaVersion(db), '3', 'Repeated initialization changed the marker');
  equal(await schema(), upgradedSchema, 'Repeated initialization changed the schema');
  equal(await snapshot(db, true), upgraded, 'Repeated initialization changed existing records');
  equal(await baselines(), expectedBaselines, 'Repeated initialization changed baselines');
  equal(await conflicts(), [], 'Repeated initialization changed conflict evidence');
  return {from: version, to: 3, templates: upgraded.templates.length, outbox: upgraded.outbox.length,
    uploads: upgraded.uploadRows.length, baselines: expectedBaselines.length, rollback: true, idempotent: true};
}

function databasePath(directory, filename) {
  if (typeof directory !== 'string' || !directory.startsWith('/') || directory.split('/').includes('..')
      || filename === 'workout.db' || !filenamePattern.test(filename)) throw new Error('Unsafe disposable database target');
  return directory.replace(/\/$/, '') + '/' + filename;
}

async function runNative(sqlite, initialize, nonce, exists) {
  if (!/^[a-f0-9]{32}$/.test(nonce)) throw new Error('Missing native test run identity');
  const directory = sqlite.defaultDatabaseDirectory;
  const results = [];
  for (const version of [1, 2]) {
    const filename = prefix + nonce + '-v' + version + '.db';
    const expectedPath = databasePath(directory, filename);
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (await exists(expectedPath + suffix)) throw new Error('Disposable database path is already occupied');
    }
    const db = await sqlite.openDatabaseAsync(filename, {useNewConnection: true}, directory);
    try {
      if (db.databasePath !== expectedPath) throw new Error('Unexpected disposable database path');
      results.push(await runScenario(db, version, initialize));
    } finally {
      await db.closeAsync();
      if (db.databasePath === expectedPath && databasePath(directory, filename) === expectedPath) {
        await sqlite.deleteDatabaseAsync(filename, directory);
      }
    }
  }
  return results;
}

module.exports = {runScenario, runNative, databasePath};
