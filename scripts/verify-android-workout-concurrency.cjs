// Node 22+, disposable Android installation and dedicated Metro.
const start = require('./android-workout-concurrency-fixture.cjs');
const verify = require('./workout-concurrency-verification.cjs');
const run = require('./metro-development-runtime.cjs');
const {parseTarget, verifyDevice} = require('./disposable-workout-verification-target.cjs');
const resultGlobal = '__androidWorkoutConcurrencyVerification';

function assertCompleted(result) {
  const checks = ['parent-stale-baseline-throws-and-rolls-back', 'child-only-stale-baseline-throws-and-rolls-back',
    'foreign-workout-ownership-rejected-without-writes', 'foreign-child-ownership-rejected-without-writes',
    'separate-account-and-workout-baselines-isolated', 'committed-reload-failure-blocks-duplicate-commit',
    'read-only-reload-preserves-later-edits-and-queue'];
  if (result?.state !== 'completed' || checks.some(check => !result.results?.some(row => row.check === check && row.passed === true)) ||
      !result.cleanup?.treesUnmounted || !result.cleanup?.databaseClosed || !result.cleanup?.disposableDatabaseDeleted || !result.cleanup?.injectionDisabled ||
      result.liveDatabaseAccess !== false || result.counts?.remoteAttempts !== 0 || result.counts?.conflicts !== 2 || result.counts?.injections !== 1 ||
      result.counts?.commits !== 9 || result.counts?.rollbacks !== 4 || result.counts?.updateCalls !== 9) {
    throw new Error(`Android concurrency verification did not pass all invariants: ${result?.message || result?.state || 'missing result'}`);
  }
}

async function main(args = [], dependencies = {}) {
  const target = parseTarget(args, {ownerRequired: true, statusAllowed: true});
  (dependencies.verifyDevice || verifyDevice)(target);
  const execute = dependencies.run || run;
  if (target.status) {
    return execute(`globalThis.__androidWorkoutConcurrencyQuery = {state: 'inspected', report: globalThis.${resultGlobal} || {state: 'not-started'}};
      if (globalThis.__androidWorkoutConcurrencyQuery.report.authenticatedUserId &&
          globalThis.__androidWorkoutConcurrencyQuery.report.authenticatedUserId !== ${JSON.stringify(target.owner)}) {
        throw new Error('Stored report belongs to a different owner');
      }`, '__androidWorkoutConcurrencyQuery', target);
  }
  const response = await (dependencies.fetch || fetch)(`${target.origin}/scripts/android-workout-concurrency-entry.bundle?platform=android&dev=true&minify=false&modulesOnly=true&runModule=false`, {
    signal: AbortSignal.timeout(45000), redirect: 'error',
  });
  if (!response.ok) throw new Error(`Metro fixture bundle failed: HTTP ${response.status}`);
  const bundle = await response.text();
  if (!bundle.includes('assertExpectedBaseline') || !bundle.includes('WorkoutConflictError')) throw new Error('Metro bundle lacks atomic workout concurrency protection');
  const asciiBundle = bundle.replace(/[^\x00-\x7f]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
  const encoded = Buffer.from(asciiBundle, 'ascii').toString('base64');
  return execute(`
    if (!globalThis.__DEV__) throw new Error('Android development runtime required');
    if (globalThis.${resultGlobal}?.state === 'running') throw new Error('Verification already running; inspect --status');
    const freshModules = new Map();
    function FixtureMessageChannel() {
      const receiver = {onmessage: null};
      this.port1 = receiver;
      this.port2 = {postMessage: value => setTimeout(() => receiver.onmessage?.({data: value}), 0)};
    }
    (new Function('__d', 'MessageChannel', 'IS_REACT_ACT_ENVIRONMENT', atob(${JSON.stringify(encoded)})))((factory, id, dependencyMap, verboseName) => {
      freshModules.set(id, {factory, dependencyMap, verboseName});
    }, FixtureMessageChannel, true);
    const liveModules = globalThis.__r.getModules();
    for (const [id, module] of freshModules) {
      const live = liveModules.get(id);
      if (live && live.verboseName !== module.verboseName) throw new Error('Metro module identities changed; isolated verification aborted');
    }
    for (const [id, module] of freshModules) {
      if (!liveModules.has(id) && (module.verboseName.startsWith('node_modules/') || module.verboseName === 'scripts/android-workout-concurrency-entry.js')) {
        globalThis.__d(module.factory, id, module.dependencyMap, module.verboseName);
      }
    }
    (${start.toString()})(freshModules, (${verify.toString()}), ${JSON.stringify(target.owner)});
  `, resultGlobal, target);
}

module.exports = {main, assertCompleted};
if (require.main === module) main(process.argv.slice(2)).then(result => {
  console.log(JSON.stringify(result, null, 2));
  if (!process.argv.includes('--status')) assertCompleted(result);
}).catch(error => {
  console.error(error.message);
  console.error('Inspect with --status before rerunning. A host timeout does not cancel native work; never reload or delete a running fixture blindly.');
  process.exitCode = 1;
});
