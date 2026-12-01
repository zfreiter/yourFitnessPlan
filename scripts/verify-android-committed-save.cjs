// Uses the existing Metro inspector transport; no app reload or live sync.
const start = require('./android-committed-save-fixture.cjs');
const run = require('./metro-development-runtime.cjs');
const {parseTarget, verifyDevice} = require('./disposable-workout-verification-target.cjs');

async function main(args = [], dependencies = {}) {
  const target = parseTarget(args);
  (dependencies.verifyDevice || verifyDevice)(target);
  const response = await (dependencies.fetch || fetch)(`${target.origin}/scripts/android-committed-save-renderer-entry.bundle?platform=android&dev=true&minify=false&modulesOnly=true&runModule=false`, {
    signal: AbortSignal.timeout(45000), redirect: 'error',
  });
  if (!response.ok) throw new Error(`Metro diagnostic bundle failed: HTTP ${response.status}`);
  const bundle = await response.text();
  if (!bundle.includes('reloadCommittedWorkout')) throw new Error('Metro bundle lacks the committed-save fix');
  // Keep the inspector expression ASCII-only. Hermes/Metro can otherwise
  // mis-handle surrogate characters in this large nested source string.
  const asciiBundle = bundle.replace(/[^\x00-\x7f]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
  const encodedBundle = Buffer.from(asciiBundle, 'ascii').toString('base64');
  return (dependencies.run || run)(`
    if (!globalThis.__DEV__) throw new Error('Android development runtime required');
    if (globalThis.__androidCommittedSaveVerification?.state === 'running') throw new Error('Verification already running; inspect its result before retrying');
    const freshModules = new Map();
    function FixtureMessageChannel() {
      const receiver = {onmessage: null};
      this.port1 = receiver;
      this.port2 = {postMessage: value => setTimeout(() => receiver.onmessage?.({data: value}), 0)};
    }
    // Capture current application factories without replacing the running app.
    // React's act flags and MessageChannel are lexical to these private factories.
    (new Function('__d', 'MessageChannel', 'IS_REACT_ACT_ENVIRONMENT', atob(${JSON.stringify(encodedBundle)})))((factory, id, dependencyMap, verboseName) => {
      freshModules.set(id, {factory, dependencyMap, verboseName});
    }, FixtureMessageChannel, true);
    const liveModules = globalThis.__r.getModules();
    for (const [id, module] of freshModules) {
      const live = liveModules.get(id);
      if (live && live.verboseName !== module.verboseName) throw new Error('Metro module identities changed; aborting isolated verification');
    }
    for (const [id, module] of freshModules) {
      if (!liveModules.has(id) && (module.verboseName.startsWith('node_modules/') || module.verboseName === 'scripts/android-committed-save-renderer-entry.js')) {
        globalThis.__d(module.factory, id, module.dependencyMap, module.verboseName);
      }
    }
    (${start.toString()})(freshModules);
  `, '__androidCommittedSaveVerification', target);
}

module.exports = {main};
if (require.main === module) main(process.argv.slice(2)).then(result => {
  console.log(JSON.stringify(result, null, 2));
  if (result.state !== 'completed') process.exitCode = 1;
}).catch(error => {
  console.error(error.message);
  console.error('On timeout, inspect __androidCommittedSaveVerification before retrying. Only the disposable fixture database may have changed.');
  process.exitCode = 1;
});
