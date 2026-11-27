const start = require('./android-workout-template-fixture.cjs');
const verify = require('./workout-template-persistence-verification.cjs');
const run = require('./metro-development-runtime.cjs');

function assertCompleted(result) {
  if (result?.state !== 'completed' || result.results?.length !== 10 || !result.results.every(row => row.passed === true) || result.summary?.checks !== 10 ||
      result.summary?.pendingOperations !== 5 || result.remoteAttempts !== 0 || result.liveDatabaseAccess !== false ||
      !result.cleanup?.databaseClosed || !result.cleanup?.disposableDatabaseDeleted) throw new Error(`Android template verification failed: ${result?.message || result?.state || 'missing result'}`);
}
async function main(args = [], dependencies = {}) {
  const execute = dependencies.run || run;
  if (args.length === 1 && args[0] === '--status') return execute("globalThis.__androidWorkoutTemplateQuery = {state:'inspected',report:globalThis.__androidWorkoutTemplatePersistence || {state:'not-started'}};", '__androidWorkoutTemplateQuery');
  if (args.length) throw new Error('Usage: node scripts/verify-android-workout-templates.cjs [--status]');
  const response = await (dependencies.fetch || fetch)('http://127.0.0.1:8081/scripts/android-workout-template-entry.bundle?platform=android&dev=true&minify=false&modulesOnly=true&runModule=false', {signal: AbortSignal.timeout(45000)});
  if (!response.ok) throw new Error(`Metro fixture bundle failed: HTTP ${response.status}`);
  const bundle = await response.text();
  if (!bundle.includes('workout_template_outbox') || !bundle.includes('WorkoutTemplateConflictError')) throw new Error('Metro bundle lacks template persistence');
  const ascii = bundle.replace(/[^\x00-\x7f]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
  const encoded = Buffer.from(ascii, 'ascii').toString('base64');
  return execute(`
    if (!globalThis.__DEV__) throw new Error('Android development runtime required');
    if (globalThis.__androidWorkoutTemplatePersistence?.state === 'running') throw new Error('Verification already running; inspect --status');
    const fresh = new Map();
    (new Function('__d', atob(${JSON.stringify(encoded)})))((factory,id,dependencyMap,verboseName) => {fresh.set(id,{factory,dependencyMap,verboseName});});
    const live = globalThis.__r.getModules();
    for (const [id,module] of fresh) {
      const existing = live.get(id);
      if (existing && existing.verboseName !== module.verboseName) throw new Error('Metro module identities changed; isolated verification aborted');
    }
    for (const [id,module] of fresh) if (!live.has(id) && module.verboseName.startsWith('node_modules/')) globalThis.__d(module.factory,id,module.dependencyMap,module.verboseName);
    (${start.toString()})(fresh, (${verify.toString()}));
  `, '__androidWorkoutTemplatePersistence');
}
module.exports = {main, assertCompleted};
if (require.main === module) main(process.argv.slice(2)).then(result => {
  console.log(JSON.stringify(result, null, 2)); if (!process.argv.includes('--status')) assertCompleted(result);
}).catch(error => {
  console.error(error.message); console.error('Inspect --status before retrying; a host timeout does not cancel native work.'); process.exitCode = 1;
});
