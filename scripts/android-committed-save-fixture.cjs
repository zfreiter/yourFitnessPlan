// Explicitly invoked inside Android Hermes. No modifications to live modules.
module.exports = function startAndroidCommittedSaveVerification(freshModules) {
  if (!globalThis.__DEV__ || typeof globalThis.__r !== 'function') throw new Error('Android Metro development runtime required');
  if (globalThis.__androidCommittedSaveVerification?.state === 'running') throw new Error('Verification already running');
  globalThis.__androidCommittedSaveVerification = {state: 'running', mode: 'isolated-native-sqlite'};
  const modules = freshModules || globalThis.__r.getModules();
  const find = name => {
    const entry = Array.from(modules).find(([, module]) => module.verboseName === name);
    if (!entry) throw new Error(`Module unavailable: ${name}`);
    return entry[0];
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  (async () => {
    let db, renderer, fixtureDeleted = false;
    const filename = `committed-save-verification-${Date.now()}-${Math.random().toString(16).slice(2)}.db`;
    const cache = new Map(), trees = [], results = [], recoveryStorage = new Map();
    const userId = 'android-committed-save-fixture';
    const auth = {user: {id: userId}, sessionKey: 'isolated-native-fixture', isLoading: false};
    const counts = {creates: 0, edits: 0, commits: 0, injections: 0, remoteAttempts: 0, navigation: 0};
    let activeTransactions = 0, armed = null, api, session, form;
    const forbidRemote = () => { counts.remoteAttempts++; throw new Error('Remote synchronization is forbidden in this fixture'); };
    const theme = {color: {accent: '#147D54', disabled: '#777777', border: '#777777', textPrimary: '#111111'}, spacing: {headerBottomMargin: 12, buttonHeight: 44}};
    function isolated(id) {
      const module = modules.get(id), name = module?.verboseName ?? '';
      if (name.startsWith('node_modules/@react-native-async-storage/async-storage/')) return {__esModule: true, default: {
        getItem: async key => recoveryStorage.get(key) ?? null,
        setItem: async (key, value) => { recoveryStorage.set(key, value); },
      }};
      if (name === 'services/database.ts') return {getDB: async () => { assert(db?.databasePath.endsWith('/' + filename), 'Fixture database isolation failed'); return db; }};
      if (name === 'lib/supabaseClient.ts') return forbidRemote();
      if (name === 'context/authContext.tsx') return {useAuth: () => auth};
      if (name === 'context/AppInitContext.tsx') return {useAppInit: () => ({isAppInitLoading: false})};
      if (name === 'context/SyncContext.tsx') return {useSync: () => ({workoutRevision: 0})};
      if (name === 'context/colorThemeContext.tsx') return {useColorTheme: () => ({theme})};
      if (name === 'node_modules/react-native/index.js') return {View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView', StyleSheet: {create: value => value}, Alert: {alert: () => { throw new Error('Unexpected validation alert'); }}};
      if (/node_modules\/react-native-safe-area-context\/(src|lib)\//.test(name)) return {useSafeAreaInsets: () => ({bottom: 0})};
      if (name === 'node_modules/expo-router/build/index.js') return {useRouter: () => ({push: () => counts.navigation++})};
      const privateReactModule = /^node_modules\/(react\/|react-test-renderer\/|react-hook-form\/|scheduler\/)/.test(name);
      if (!privateReactModule && !/^(services|utils|types|hooks|context|features)\//.test(name)) return globalThis.__r(id);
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
          try { const result = await original(task); counts.commits++; return result; }
          finally { activeTransactions--; }
        };
      }
      if (name === 'services/syncService.ts') {
        for (const key of ['sync', 'refreshWorkouts', 'pushToSupabase', 'pullFromSupabase']) output.exports.syncService[key] = forbidRemote;
      }
      if (name === 'services/workoutService.ts') {
        const service = output.exports.workoutService, read = service.getWorkoutById;
        service.getWorkoutById = async (owner, workoutId) => {
          // Before/during a transaction this is always an ordinary read.
          if (armed?.id === workoutId && activeTransactions === 0 && counts.commits > armed.afterCommit) {
            const injection = armed;
            armed = null; // One-shot, consumed before throwing.
            const persisted = await db.getFirstAsync('SELECT user_id,name FROM workouts WHERE id=?', [workoutId]);
            assert(owner === userId && persisted?.user_id === userId && persisted.name === injection.name, 'Injection requires a verified committed fixture row');
            assert(!await db.isInTransactionAsync(), 'Injection must run outside the SQLite transaction');
            counts.injections++;
            console.log('[committed-save-verification]', {operation: injection.operation, phase: 'post-commit-read-failure', fixtureOnly: true});
            throw new Error('Development-only one-shot post-commit hydration failure');
          }
          return read(owner, workoutId);
        };
        for (const [key, counter] of [['insertWorkout', 'creates'], ['updateWorkout', 'edits']]) {
          const original = service[key];
          service[key] = async (...args) => {
            counts[counter]++;
            const result = await original(...args);
            if (result.reloadError) results.push({check: `${counter}-reports-committed-success-with-reload-error`, passed: result.success === true && result.data === null && !result.error});
            return result;
          };
        }
      }
      return output.exports;
    }
    const load = name => isolated(find(name));
    const sqlite = globalThis.__r(find('node_modules/expo-sqlite/build/index.js'));
    const queue = () => db.getAllAsync('SELECT * FROM sync_queue ORDER BY id');
    const equalQueue = async snapshot => assert(JSON.stringify(await queue()) === JSON.stringify(snapshot), 'A read-only reload or repeated save changed queue history');
    const record = (check, details = {}) => { results.push({check, passed: true, ...details}); console.log('[committed-save-verification]', {check, passed: true}); };
    const fixture = id => ({id, user_id: userId, name: id, workoutType: 'strength', scheduled_datetime: '2035-04-07T12:00:00.000Z', is_completed: 0, completed_at: null,
      exercises: [{id: `${id}-exercise`, workout_id: id, exercise_id: 'fixture-catalog', exercise_name: 'Fixture exercise', exercise_order: 0, validUnits: ['reps'], sets: [{id: `${id}-set`, workout_exercise_id: `${id}-exercise`, reps: 12, set_order: 1, is_warmup: 0, is_max: 0}]}], cardio_entries: [], circuit_rounds: []});
    try {
      renderer = isolated(find('node_modules/react-test-renderer/index.js'));
      const React = isolated(find('node_modules/react/index.js'));
      db = await sqlite.openDatabaseAsync(filename);
      for (const statement of globalThis.__r(find('services/schema.ts')).SCHEMA_STATEMENTS) await db.execAsync(statement);
      await db.execAsync("PRAGMA foreign_keys=ON; INSERT INTO profiles (id) VALUES ('android-committed-save-fixture'); INSERT INTO exercises (id,name) VALUES ('fixture-catalog','Fixture exercise');");
      const workouts = load('services/workoutService.ts').workoutService;
      const {WorkoutProvider, useWorkout} = load('context/workoutContext.tsx');
      const {WorkoutSessionProvider, useWorkoutSession} = load('context/WorkoutSessionContext.tsx');
      const {CreateWorkoutButton} = load('features/create-workout/components/createWorkoutButton.tsx');
      // RHF is shared with the cloned production components, not reimplemented.
      const rhfEntry = Array.from(modules).find(([, m]) => /node_modules\/react-hook-form\/dist\/index\.(esm|cjs)\.(m?js)$/.test(m.verboseName || ''));
      assert(rhfEntry, 'React Hook Form module unavailable');
      const {useForm, FormProvider} = isolated(rhfEntry[0]);
      function Probe() { api = useWorkout(); return null; }
      function SessionProbe() { session = useWorkoutSession(); return null; }
      function Harness({initial, editing}) {
        form = useForm({defaultValues: initial});
        return React.createElement(WorkoutProvider, null, React.createElement(Probe),
          React.createElement(FormProvider, form, editing
            ? React.createElement(WorkoutSessionProvider, {workout: initial}, React.createElement(SessionProbe))
            : React.createElement(CreateWorkoutButton)));
      }
      const mount = async (initial, editing) => {
        let tree;
        await renderer.act(async () => { tree = renderer.create(React.createElement(Harness, {initial, editing})); });
        trees.push(tree);
        return tree;
      };
      const settle = async predicate => {
        for (let i = 0; i < 200; i++) {
          await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
          if (predicate()) return;
        }
        throw new Error('Fixture React state did not settle');
      };
      const created = fixture('android-fixture-created');
      const createTree = await mount(created, false);
      await settle(() => !!api);
      const createButton = () => createTree.root.findAll(node => node.type === 'Pressable' && node.props.children?.props?.children === 'Create workout')[0];
      const submit = createButton().props.onPress;
      armed = {id: created.id, name: created.name, afterCommit: counts.commits, operation: 'creation'};
      await renderer.act(async () => { await submit(); });
      assert(armed === null && counts.injections === 1, 'Creation injection was not consumed');
      assert(counts.creates === 1 && createButton().props.disabled && counts.navigation === 1, 'Committed creation did not lock or navigate');
      assert(api.workoutLoadError?.includes('Workout saved'), 'Creation reload failure was not exposed');
      const afterCreation = await queue();
      await renderer.act(async () => { await submit(); await submit(); });
      assert(counts.creates === 1, 'Committed creation was resubmitted');
      await equalQueue(afterCreation);
      record('creation-repeat-submission-blocked', {queueCount: afterCreation.length});
      await renderer.act(async () => { await createTree.root.findByProps({accessibilityLabel: 'Retry loading workouts'}).props.onPress(); });
      await settle(() => api.workouts.some(workout => workout.id === created.id));
      assert(api.workouts.find(workout => workout.id === created.id).exercises[0].sets[0].reps === 12 && api.workoutLoadError === null, 'Creation reload restored incorrect data');
      await equalQueue(afterCreation);
      record('creation-read-only-reload-restores-workout');
      await renderer.act(async () => { createTree.unmount(); });
      trees.pop();

      const editing = fixture('android-fixture-edited');
      assert((await workouts.insertWorkout(editing, userId)).success, 'Edit fixture creation failed');
      const canonical = await workouts.getWorkoutById(userId, editing.id);
      const editTree = await mount(canonical, true);
      await settle(() => session && api.workouts.length === 2);
      const addedId = 'android-fixture-added-exercise';
      await renderer.act(async () => {
        form.setValue('name', 'Committed edit');
        form.setValue('exercises', [...canonical.exercises, {...canonical.exercises[0], id: addedId, exercise_order: 1, sets: [{...canonical.exercises[0].sets[0], id: 'android-fixture-added-set', workout_exercise_id: addedId}]}]);
      });
      const staleSave = session.saveWorkout;
      armed = {id: editing.id, name: 'Committed edit', afterCommit: counts.commits, operation: 'editing'};
      let saved;
      await renderer.act(async () => { saved = await staleSave(); });
      assert(saved.success && counts.injections === 2 && armed === null && !session.saveError && !session.isUpdateNeeded, 'Committed edit was treated as a persistence failure');
      assert(api.workouts.find(workout => workout.id === editing.id).name === canonical.name, 'Failed reload published a partial editing snapshot');
      const afterEdit = await queue(), editCount = counts.edits;
      await renderer.act(async () => { await staleSave(); await staleSave(); form.setValue('name', 'Further local edit'); await staleSave(); });
      assert(counts.edits === editCount, 'Editing retried committed writes before canonical reload');
      await equalQueue(afterEdit);
      record('editing-stale-baseline-writes-blocked', {queueCount: afterEdit.length});
      await renderer.act(async () => { await editTree.root.findByProps({accessibilityLabel: 'Reload saved workout'}).props.onPress(); });
      assert(api.workouts.find(workout => workout.id === editing.id).exercises.length === 2, 'Canonical reload lost committed children');
      assert(form.getValues('name') === 'Further local edit' && session.isUpdateNeeded, 'Read-only recovery lost later form edits');
      await equalQueue(afterEdit);
      record('editing-read-only-reload-restores-canonical-baseline');
      let secondChanges;
      const update = workouts.updateWorkout;
      workouts.updateWorkout = async (...args) => { secondChanges = args[2]; return update(...args); };
      await renderer.act(async () => { assert((await staleSave()).success, 'Next intentional edit failed'); await staleSave(); });
      assert(counts.edits === editCount + 1 && secondChanges.exercisesToInsert.length === 0 && secondChanges.setsToInsert.length === 0, 'Next edit repeated already-committed inserts');
      assert((await queue()).length === afterEdit.length + 1, 'Repeated save added extra queue operations');
      assert((await db.getFirstAsync('SELECT COUNT(*) AS count FROM workout_exercises WHERE workout_id=?', [editing.id])).count === 2, 'Duplicate workout exercises persisted');
      assert(!session.isUpdateNeeded && counts.remoteAttempts === 0 && results.every(result => result.passed), 'Final fixture invariant failed');
      record('next-edit-does-not-repeat-committed-child-inserts');
    } finally {
      armed = null;
      if (renderer) for (const tree of trees) await renderer.act(async () => { tree.unmount(); });
      if (db) { await db.closeAsync(); db = null; }
      assert(/^committed-save-verification-\d+-[a-f0-9]+\.db$/.test(filename), 'Unexpected fixture cleanup target');
      await sqlite.deleteDatabaseAsync(filename);
      fixtureDeleted = true;
      cache.clear();
      recoveryStorage.clear();
    }
    return {state: 'completed', mode: 'isolated-native-sqlite-and-react', results, counts, injectionDisabled: armed === null, disposableDatabaseDeleted: fixtureDeleted, liveDatabaseAccess: false, remoteWrites: 0};
  })().then(result => { globalThis.__androidCommittedSaveVerification = result; }, error => {
    globalThis.__androidCommittedSaveVerification = {state: 'failed', message: error.message, injectionDisabled: true};
  });
};
