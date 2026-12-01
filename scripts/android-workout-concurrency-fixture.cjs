// Explicit inspector invocation only. Production transactions and ownership
// validation execute unchanged, with a private database dependency and modules.
module.exports = function startAndroidWorkoutConcurrency(freshModules, verify, expectedOwnerId) {
  if (!globalThis.__DEV__ || typeof globalThis.__r !== 'function') throw new Error('Android Metro development runtime required');
  if (globalThis.__androidWorkoutConcurrencyVerification?.state === 'running') throw new Error('Verification already running; inspect --status before retrying');
  if (globalThis.__androidCommittedSaveVerification?.state === 'running') throw new Error('Committed-save verification is already running');
  if (!(freshModules instanceof Map) || typeof verify !== 'function') throw new Error('Fresh fixture factories and scenario driver required');
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(expectedOwnerId)) throw new Error('Explicit disposable owner required');
  const report = globalThis.__androidWorkoutConcurrencyVerification = {
    state: 'running', phase: 'preflight', mode: 'isolated-android-sqlite', results: [],
    counts: {commits: 0, rollbacks: 0, conflicts: 0, updateCalls: 0, injections: 0, remoteAttempts: 0},
    cleanup: {treesUnmounted: false, databaseClosed: false, disposableDatabaseDeleted: false, injectionDisabled: false},
    liveDatabaseAccess: false,
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const modules = freshModules, live = globalThis.__r.getModules();
  const find = (registry, name) => {
    const entry = Array.from(registry).find(([, module]) => module.verboseName === name);
    assert(entry, `Module unavailable: ${name}`);
    return entry[0];
  };
  const record = (check, details = {}) => {
    report.phase = check;
    report.results.push({check, passed: true, ...details});
    console.log('[workout-concurrency-verification]', {check, passed: true});
  };
  (async () => {
    let db, sqlite, renderer, armed = null, activeTransactions = 0, lastConflict = null;
    const cache = new Map(), trees = [], recoveryStorage = new Map();
    const token = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const filename = `workout-concurrency-verification-${token}.db`;
    let failure = null;
    try {
      const native = globalThis.__r(find(live, 'node_modules/react-native/index.js'));
      assert(native.Platform.OS === 'android', 'Android native runtime required');
      // Read the already-initialized client's local, unexpired session only.
      // getSession/getUser could refresh auth over the network; neither is used.
      const authId = find(live, 'lib/supabaseClient.ts');
      assert(live.get(authId).isInitialized, 'Sign into the Android test account first');
      const clientAuth = globalThis.__r(authId).supabase.auth;
      assert(clientAuth.persistSession && clientAuth.storage?.getItem && typeof clientAuth.storageKey === 'string', 'Local persisted auth storage unavailable');
      const readSession = async () => {
        const raw = await clientAuth.storage.getItem(clientAuth.storageKey);
        const session = raw && JSON.parse(raw);
        assert(typeof session?.user?.id === 'string' && session.user.id && typeof session.access_token === 'string' && session.expires_at * 1000 > Date.now() + 30000,
          'A signed-in, unexpired local test session is required');
        return session;
      };
      const initialSession = await readSession(), ownerId = initialSession.user.id;
      assert(ownerId === expectedOwnerId, 'Active local session does not match the explicitly selected disposable owner');
      const syncId = find(live, 'services/syncService.ts');
      assert(live.get(syncId).isInitialized, 'Wait for app initialization before verification');
      const liveSync = globalThis.__r(syncId).syncService;
      const checkAccount = async () => {
        const current = await readSession();
        assert(current.user.id === ownerId && current.access_token === initialSession.access_token, 'Authenticated session changed; fixture aborted');
        assert(!liveSync.isSyncActive(ownerId), 'Wait for startup/manual synchronization to finish');
      };
      await checkAccount();
      report.authenticatedUserId = ownerId;
      report.fixtureDatabase = filename;
      const otherOwnerId = `workout-concurrency-foreign-${token}`;
      const auth = {user: {id: ownerId}, sessionKey: token, isLoading: false};
      const forbidRemote = () => { report.counts.remoteAttempts++; throw new Error('Remote access forbidden in isolated concurrency verification'); };
      function isolated(id) {
        const module = modules.get(id), name = module?.verboseName ?? '';
        if (name.startsWith('node_modules/@react-native-async-storage/async-storage/')) return {__esModule: true, default: {
          getItem: async key => recoveryStorage.get(key) ?? null,
          setItem: async (key, value) => { recoveryStorage.set(key, value); },
        }};
        if (name === 'services/database.ts') return {getDB: async () => {
          assert(db?.databasePath.endsWith('/' + filename), 'Fixture database isolation failed');
          return db;
        }};
        if (name === 'lib/supabaseClient.ts') return forbidRemote();
        if (name === 'context/authContext.tsx') return {useAuth: () => auth};
        if (name === 'context/AppInitContext.tsx') return {useAppInit: () => ({isAppInitLoading: false})};
        if (name === 'context/SyncContext.tsx') return {useSync: () => ({workoutRevision: 0})};
        if (name === 'node_modules/react-native/index.js') return {View: 'View', Text: 'Text', Pressable: 'Pressable'};
        const privateReact = /^node_modules\/(react\/|react-test-renderer\/|react-hook-form\/|scheduler\/)/.test(name);
        if (!privateReact && !/^(services|utils|types|hooks|context|features)\//.test(name)) return globalThis.__r(id);
        assert(module?.factory, `Missing private factory: ${name}`);
        if (cache.has(id)) return cache.get(id).exports;
        const output = {exports: {}};
        cache.set(id, output);
        const importDefault = key => { const value = isolated(key); return value?.__esModule ? value.default : value; };
        const importAll = key => { const value = isolated(key); return value?.__esModule ? value : {...value, default: value}; };
        module.factory(globalThis, isolated, importDefault, importAll, output, output.exports, module.dependencyMap);
        if (name === 'services/localTransaction.ts') {
          const original = output.exports.withLocalTransaction;
          output.exports.withLocalTransaction = async task => {
            activeTransactions++;
            try {
              const result = await original(async tx => {
                try { return await task(tx); }
                catch (error) {
                  const {WorkoutConflictError} = isolated(find(modules, 'utils/workoutBaseline.ts'));
                  if (error instanceof WorkoutConflictError) { lastConflict = error; report.counts.conflicts++; }
                  throw error; // Observe only. Native SQLite must receive the throw.
                }
              });
              report.counts.commits++;
              return result;
            } catch (error) { report.counts.rollbacks++; throw error; }
            finally { activeTransactions--; }
          };
        }
        if (name === 'services/syncService.ts') {
          for (const method of ['sync', 'refreshWorkouts', 'pushToSupabase', 'pullFromSupabase']) output.exports.syncService[method] = forbidRemote;
        }
        if (name === 'services/workoutService.ts') {
          const service = output.exports.workoutService, read = service.getWorkoutById, update = service.updateWorkout;
          service.updateWorkout = async (...args) => { report.counts.updateCalls++; return update(...args); };
          service.getWorkoutById = async (owner, id) => {
            if (armed?.id === id && activeTransactions === 0 && report.counts.commits > armed.afterCommit) {
              const injection = armed;
              armed = null;
              assert(owner === ownerId && !await db.isInTransactionAsync(), 'Reload failure injection attempted inside transaction or for another owner');
              const row = await db.getFirstAsync('SELECT user_id,name FROM workouts WHERE id=?', [id]);
              assert(row?.user_id === ownerId && row.name === injection.name, 'Reload failure injection requires a verified committed fixture row');
              report.counts.injections++;
              throw new Error('Development-only post-commit reload failure');
            }
            return read(owner, id);
          };
        }
        return output.exports;
      }
      const load = name => isolated(find(modules, name));
      sqlite = globalThis.__r(find(live, 'node_modules/expo-sqlite/build/index.js'));
      db = await sqlite.openDatabaseAsync(filename);
      assert(db.databasePath.endsWith('/' + filename), 'Unexpected disposable database path');
      for (const statement of load('services/schema.ts').SCHEMA_STATEMENTS) await db.execAsync(statement);
      await db.execAsync('PRAGMA foreign_keys=ON');
      await db.runAsync('INSERT INTO profiles (id) VALUES (?), (?)', [ownerId, otherOwnerId]);
      await db.runAsync('INSERT INTO exercises (id,name) VALUES (?,?)', [`catalog-${token}`, 'Disposable concurrency exercise']);
      const fixture = (label, owner = ownerId) => {
        const id = `concurrency-${label}-${token}`, exerciseId = `${id}-exercise`;
        return {id, user_id: owner, name: `Disposable ${label}`, workoutType: 'strength', scheduled_datetime: '2035-04-07T12:00:00.000Z', is_completed: 0, completed_at: null,
          exercises: [{id: exerciseId, workout_id: id, exercise_id: `catalog-${token}`, exercise_name: 'Disposable exercise', exercise_order: 0, validUnits: ['reps', 'weight'],
            sets: [{id: `${id}-set`, workout_exercise_id: exerciseId, reps: 12, weight: 20, set_order: 1, is_warmup: 0, is_max: 0}]}], cardio_entries: [], circuit_rounds: []};
      };
      const workouts = load('services/workoutService.ts').workoutService;
      const {WorkoutConflictError} = load('utils/workoutBaseline.ts');
      await verify({workouts, buildWorkoutChanges: load('utils/workoutChangeUtils.ts').buildWorkoutChanges,
        WorkoutConflictError, db, ownerId, otherOwnerId, fixture, checkAccount, record,
        observe: () => ({conflicts: report.counts.conflicts, lastConflict})});

      report.phase = 'committed-reload-failure-barrier';
      await checkAccount();
      const initial = fixture('reload-barrier');
      assert((await workouts.insertWorkout(initial, ownerId)).success, 'Reload barrier fixture creation failed');
      const baseline = await workouts.getWorkoutById(ownerId, initial.id);
      renderer = isolated(find(modules, 'node_modules/react-test-renderer/index.js'));
      const React = isolated(find(modules, 'node_modules/react/index.js'));
      const {WorkoutProvider, useWorkout} = load('context/workoutContext.tsx');
      const {WorkoutSessionProvider, useWorkoutSession} = load('context/WorkoutSessionContext.tsx');
      const rhf = Array.from(modules).find(([, module]) => /node_modules\/react-hook-form\/dist\/index\.(esm|cjs)\.(m?js)$/.test(module.verboseName || ''));
      assert(rhf, 'React Hook Form unavailable');
      const {useForm, FormProvider} = isolated(rhf[0]);
      let form, session, api, tree;
      function Probe() { session = useWorkoutSession(); api = useWorkout(); return null; }
      function Harness() {
        form = useForm({defaultValues: baseline});
        return React.createElement(WorkoutProvider, null, React.createElement(FormProvider, form,
          React.createElement(WorkoutSessionProvider, {workout: baseline}, React.createElement(Probe))));
      }
      await renderer.act(async () => { tree = renderer.create(React.createElement(Harness)); });
      trees.push(tree);
      for (let attempt = 0; attempt < 200 && (!api || api.workouts.length !== 3); attempt++) {
        await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      assert(session && api?.workouts.length === 3, 'Fixture provider initialization did not settle');
      await renderer.act(async () => { form.setValue('name', 'Committed once despite failed reload'); });
      const staleSave = session.saveWorkout, commitsBefore = report.counts.commits, callsBefore = report.counts.updateCalls;
      armed = {id: initial.id, name: form.getValues('name'), afterCommit: commitsBefore};
      let saved;
      await renderer.act(async () => { saved = await staleSave(); });
      assert(saved.success && armed === null && report.counts.injections === 1 && !session.saveError && !session.isUpdateNeeded, 'Committed reload failure was treated as a failed save');
      assert(report.counts.commits === commitsBefore + 1 && report.counts.updateCalls === callsBefore + 1, 'Reload failure did not commit exactly once');
      assert(api.pendingCommittedWorkouts[initial.id], 'Context did not retain the committed reload barrier');
      const queue = () => db.getAllAsync('SELECT * FROM sync_queue ORDER BY id');
      const afterCommit = JSON.stringify(await queue());
      await renderer.act(async () => { await staleSave(); await staleSave(); form.setValue('name', 'Later unsaved edit'); });
      await renderer.act(async () => { await staleSave(); assert(!await session.saveForNavigation(), 'Navigation save bypassed the reload barrier'); });
      assert(report.counts.commits === commitsBefore + 1 && report.counts.updateCalls === callsBefore + 1 && JSON.stringify(await queue()) === afterCommit,
        'Repeated save crossed the committed reload barrier or duplicated queue entries');
      record('committed-reload-failure-blocks-duplicate-commit');
      await renderer.act(async () => { await tree.root.findByProps({accessibilityLabel: 'Reload saved workout'}).props.onPress(); });
      assert(form.getValues('name') === 'Later unsaved edit' && session.isUpdateNeeded, 'Read-only reload lost newer edits');
      assert(api.workouts.find(row => row.id === initial.id)?.name === 'Committed once despite failed reload', 'Read-only reload did not publish the committed workout');
      assert(report.counts.commits === commitsBefore + 1 && report.counts.updateCalls === callsBefore + 1 && JSON.stringify(await queue()) === afterCommit,
        'Read-only reload issued another commit');
      record('read-only-reload-preserves-later-edits-and-queue');
      await checkAccount();
      assert(report.counts.conflicts === 2 && report.counts.remoteAttempts === 0, 'Final conflict or remote-access invariant failed');
    } catch (error) { failure = error; }
    finally {
      armed = null;
      report.cleanup.injectionDisabled = true;
      const cleanupErrors = [];
      if (renderer) for (const tree of trees) {
        try { await renderer.act(async () => { tree.unmount(); }); }
        catch (error) { cleanupErrors.push(`Unmount failed: ${error.message}`); }
      }
      report.cleanup.treesUnmounted = cleanupErrors.length === 0;
      if (db) {
        try { await db.closeAsync(); report.cleanup.databaseClosed = true; }
        catch (error) { cleanupErrors.push(`Close failed: ${error.message}`); }
        if (report.cleanup.databaseClosed) {
          try {
            assert(/^workout-concurrency-verification-\d+-[a-f0-9]+\.db$/.test(filename), 'Unsafe fixture cleanup target');
            await sqlite.deleteDatabaseAsync(filename);
            report.cleanup.disposableDatabaseDeleted = true;
          } catch (error) { cleanupErrors.push(`Delete failed: ${error.message}`); }
        }
      }
      cache.clear();
      recoveryStorage.clear();
      if (cleanupErrors.length) { report.cleanup.errors = cleanupErrors; failure = failure || new Error('Fixture cleanup failed'); }
    }
    report.state = failure ? 'failed' : 'completed';
    report.phase = failure ? report.phase : 'complete';
    if (failure) report.message = failure.message;
  })().catch(error => { report.state = 'failed'; report.message = error.message; });
  return 'Android workout concurrency verification started';
};
