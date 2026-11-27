module.exports = function startAndroidWorkoutTemplateVerification(freshModules, verify) {
  if (!globalThis.__DEV__ || typeof globalThis.__r !== 'function') throw new Error('Android Metro development runtime required');
  if (globalThis.__androidWorkoutTemplatePersistence?.state === 'running') throw new Error('Template verification already running; inspect --status');
  if (!(freshModules instanceof Map) || typeof verify !== 'function') throw new Error('Fresh factories and shared scenario driver required');
  const report = globalThis.__androidWorkoutTemplatePersistence = {state: 'running', mode: 'isolated-android-sqlite', phase: 'preflight', results: [],
    liveDatabaseAccess: false, remoteAttempts: 0, cleanup: {databaseClosed: false, disposableDatabaseDeleted: false}};
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const live = globalThis.__r.getModules(), modules = freshModules;
  const find = (registry, name) => {
    const entry = Array.from(registry).find(([, value]) => value.verboseName === name);
    assert(entry, `Module unavailable: ${name}`); return entry[0];
  };
  (async () => {
    let db, sqlite, failure;
    const cache = new Map(), token = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const filename = `template-persistence-verification-${token}.db`;
    try {
      assert(globalThis.__r(find(live, 'node_modules/react-native/index.js')).Platform.OS === 'android', 'Android native runtime required');
      const authId = find(live, 'lib/supabaseClient.ts');
      assert(live.get(authId).isInitialized, 'Sign into the test account first');
      const auth = globalThis.__r(authId).supabase.auth;
      assert(auth.persistSession && auth.storage?.getItem && typeof auth.storageKey === 'string', 'Local authenticated session storage unavailable');
      const readSession = async () => {
        const session = JSON.parse(await auth.storage.getItem(auth.storageKey));
        assert(session?.user?.id && session.access_token && session.expires_at * 1000 > Date.now() + 30000, 'A locally signed-in, unexpired test session is required');
        return session;
      };
      const initial = await readSession(), ownerId = initial.user.id;
      report.authenticatedOwnerUsed = true; report.fixtureDatabase = filename;
      function isolated(id) {
        const module = modules.get(id), name = module?.verboseName ?? '';
        if (name === 'services/database.ts') return {getDB: async () => {
          assert(db?.databasePath.endsWith('/' + filename), 'Fixture database isolation failed'); return db;
        }};
        if (name === 'lib/supabaseClient.ts') { report.remoteAttempts++; throw new Error('Remote clients are forbidden in this fixture'); }
        if (!/^(services|utils|types)\//.test(name)) return globalThis.__r(id);
        assert(module?.factory, `Private factory unavailable: ${name}`);
        if (cache.has(id)) return cache.get(id).exports;
        const output = {exports: {}}; cache.set(id, output);
        const importDefault = key => { const value = isolated(key); return value?.__esModule ? value.default : value; };
        const importAll = key => { const value = isolated(key); return value?.__esModule ? value : {...value, default: value}; };
        module.factory(globalThis, isolated, importDefault, importAll, output, output.exports, module.dependencyMap);
        return output.exports;
      }
      const load = name => isolated(find(modules, name));
      sqlite = globalThis.__r(find(live, 'node_modules/expo-sqlite/build/index.js'));
      db = await sqlite.openDatabaseAsync(filename);
      assert(db.databasePath.endsWith('/' + filename), 'Unexpected disposable database path');
      for (const statement of load('services/schema.ts').SCHEMA_STATEMENTS) await db.execAsync(statement);
      await db.execAsync('PRAGMA foreign_keys=ON');
      const serviceModule = load('services/workoutTemplateService.ts');
      const summary = await verify({db, service: serviceModule.workoutTemplateService,
        initialize: load('services/workoutTemplateSchema.ts').initializeWorkoutTemplateSchema,
        ownerId, otherOwnerId: `template-foreign-${token}`, prefix: `template-fixture-${token}`,
        ConflictError: serviceModule.WorkoutTemplateConflictError, StoredDataError: serviceModule.WorkoutTemplateStoredDataError,
        record: check => { report.phase = check; report.results.push({check, passed: true}); console.log('[template-persistence-verification]', {check, passed: true}); },
        reopen: async () => {
          await db.closeAsync(); db = null;
          db = await sqlite.openDatabaseAsync(filename);
          assert(db.databasePath.endsWith('/' + filename), 'Reopen database isolation failed');
          await db.execAsync('PRAGMA foreign_keys=ON'); return db;
        },
      });
      const current = await readSession();
      assert(current.user.id === ownerId && current.access_token === initial.access_token, 'Session changed during verification');
      assert(report.remoteAttempts === 0, 'Unexpected remote access');
      report.summary = summary;
    } catch (error) { failure = error; }
    finally {
      if (db) {
        try { await db.closeAsync(); report.cleanup.databaseClosed = true; }
        catch (error) { failure = failure || error; report.cleanup.closeError = error.message; }
      }
      if (sqlite && report.cleanup.databaseClosed) {
        try {
          assert(/^template-persistence-verification-\d+-[a-f0-9]+\.db$/.test(filename), 'Unsafe fixture cleanup target');
          await sqlite.deleteDatabaseAsync(filename); report.cleanup.disposableDatabaseDeleted = true;
        } catch (error) { failure = failure || error; report.cleanup.deleteError = error.message; }
      }
      cache.clear();
    }
    report.state = failure ? 'failed' : 'completed'; if (failure) report.message = failure.message;
  })().catch(error => { report.state = 'failed'; report.message = error.message; });
  return 'Android template persistence verification started';
};
