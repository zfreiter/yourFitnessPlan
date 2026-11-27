// Development-only emulator fixtures. Open Templates first, and open Create Workout for catalog-backed fixtures.
const run = require('./metro-development-runtime.cjs');

function expression(ownerId, cleanup, forCreateWorkout = false) {
  return `
    if (!globalThis.__DEV__ || typeof __r !== 'function') throw new Error('Android development runtime required');
    if (globalThis.__templateLibraryFixtures?.state === 'running') throw new Error('Fixtures are running; inspect --status before retrying');
    const find = name => {
      const entry = Array.from(__r.getModules()).find(([, value]) => value.verboseName === name && value.isInitialized);
      if (!entry) throw new Error('Open Templates and Create Workout first; initialized module unavailable: ' + name);
      return __r(entry[0]);
    };
    if (find('node_modules/react-native/index.js').Platform.OS !== 'android') throw new Error('Android required');
    const auth = find('lib/supabaseClient.ts').supabase.auth;
    const service = find('services/workoutTemplateService.ts').workoutTemplateService;
    const owner = ${JSON.stringify(ownerId)};
    const previous = globalThis.__templateLibraryFixtures;
    if (previous?.rows?.length && previous.owner !== owner) throw new Error('Previous fixture manifest belongs to another account; preserve it and sign back into that account for cleanup');
    if (${cleanup} && previous?.owner !== owner) throw new Error('No fixture manifest for this account');
    if (!${cleanup} && previous?.owner === owner && previous?.rows?.length) throw new Error('Clean up the previous fixtures before seeding again');
    const report = globalThis.__templateLibraryFixtures = {state:'running', owner, rows: ${cleanup} ? (previous?.rows || []) : []};
    (async () => {
      const check = async () => {
        const session = JSON.parse(await auth.storage.getItem(auth.storageKey));
        if (session?.user?.id !== owner || !(session.expires_at * 1000 > Date.now() + 30000)) throw new Error('Sign into the specified disposable test account with an unexpired session');
      };
      await check();
      if (${cleanup}) {
        if (previous?.owner !== owner) throw new Error('No fixture manifest for this account');
        for (const row of report.rows) {
          await check();
          const saved = await service.get(owner, row.id);
          if (saved) {
            if (saved.revision !== row.revision) throw new Error('Fixture changed; review it in Templates instead of automatic cleanup');
            await service.delete(owner, row.id, row.revision);
          }
        }
        report.rows = [];
      } else {
        const prefix = 'Disposable UI ' + Date.now();
        const forCreateWorkout = ${forCreateWorkout};
        const catalog = forCreateWorkout
          ? (await find('services/exerciseService.ts').exerciseService.getExercises())
            .filter(exercise => exercise.types.includes('strength') && exercise.validUnits.includes('reps')).slice(0, 2)
          : [];
        if (forCreateWorkout && catalog.length < 2) throw new Error('Two local strength catalog exercises with rep tracking are required');
        const variants = forCreateWorkout ? ['strength','cardio','circuit','missing catalog'] : ['strength','cardio','circuit'];
        for (const variant of variants) {
          await check();
          const type = variant === 'missing catalog' ? 'strength' : variant;
          const circuit = type === 'circuit';
          const usable = forCreateWorkout && variant !== 'missing catalog';
          const exercises = type === 'cardio' ? [] : (usable ? [1,2,3,4] : [1,2]).map((n, index) => {
            const exercise = usable ? catalog[index % 2] : null;
            const group = n <= 2 ? 1 : 2;
            const validUnits = exercise?.validUnits ?? ['reps','weight'];
            return {
              key: 'exercise:' + n, exercise_id: exercise?.id ?? null,
              exercise_name: exercise?.name ?? (n === 1 ? 'Fixture squat' : 'Fixture lunge'), exercise_order: index,
              validUnits, group_key: (circuit ? 'circuit:' : 'group:') + group,
              group_type: circuit ? 'circuit' : group === 1 ? 'superset' : 'compound_set',
              circuit_key: circuit ? 'circuit:' + group : null, round_number: circuit ? 3 : null,
              sets: [{key:'set:' + n, set_order:1, reps:8, weight:validUnits.includes('weight') ? 20 : undefined, is_warmup:0, is_max:0}]
            };
          });
          const content = {version:1, name: 'Disposable ' + type, workoutType:type, duration:20, exercises,
            circuit_rounds: circuit ? (usable ? [1,2] : [1]).map(n => (
              {key:'circuit:' + n, round_number:3, rest_after_round:60, notes:'Disposable circuit ' + n}
            )) : [],
            cardio_entries: type === 'cardio' ? [{key:'cardio:1',activity:'sprint',mode:'intervals',duration:10,distance:1,
              is_finisher:0,entry_order:1,intervals:[{key:'interval:1',interval_order:1,work_duration:30,rest_duration:15}]}] : []};
          const label = forCreateWorkout ? 'Create Workout ' + variant : 'Library ' + variant;
          const row = await service.create(owner, {name: prefix + ' ' + label, content});
          report.rows.push({id:row.id, revision:row.revision});
        }
      }
      report.state = 'completed';
    })().catch(error => {report.state='failed'; report.message=error.message;});
  `;
}

async function main(args, execute = run) {
  if (args.length === 1 && args[0] === '--status') return execute("globalThis.__templateLibraryFixtureStatus = {state:'inspected', report:globalThis.__templateLibraryFixtures || {state:'not-started'}};", '__templateLibraryFixtureStatus');
  if (args.length !== 2 || !['--seed', '--seed-create-workout', '--cleanup'].includes(args[0]) || !args[1].trim()) {
    throw new Error('Usage: node scripts/template-library-fixtures.cjs --seed|--seed-create-workout|--cleanup TEST_ACCOUNT_ID | --status');
  }
  return execute(expression(args[1], args[0] === '--cleanup', args[0] === '--seed-create-workout'), '__templateLibraryFixtures');
}
module.exports = {main, expression};
if (require.main === module) main(process.argv.slice(2)).then(result => {
  console.log(JSON.stringify(result, null, 2));
  if (!process.argv.includes('--status') && result?.state !== 'completed') process.exitCode = 1;
}).catch(error => {console.error(error.message); console.error('Inspect --status before retrying; a host timeout does not cancel native work.'); process.exitCode = 1;});
