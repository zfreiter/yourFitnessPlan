const {execFileSync, spawnSync} = require('node:child_process');
const {verifyNetworkIsolation} = require('./network-isolation.cjs');

const serial = 'emulator-5556';
const avd = 'WorkoutTemplateTest';
const app = 'com.anonymous.yourFitnessPlan';
const {metro, requestManifest, verifyManifest} = require('./metro-manifest.cjs');

function adb(...args) {
  return execFileSync('adb', ['-s', serial, ...args], {encoding: 'utf8', timeout: 10000}).trim();
}

function verifyDevice() {
  if (adb('get-state') !== 'device' || adb('shell', 'getprop', 'ro.boot.qemu.avd_name') !== avd) {
    throw new Error('Expected emulator-5556 to be WorkoutTemplateTest');
  }
  if (!adb('shell', 'pm', 'path', app).startsWith('package:')) throw new Error('Development package missing');
  const reverse = adb('reverse', '--list').split(/\r?\n/);
  if (reverse.length !== 1 || !/\btcp:8082 tcp:8082$/.test(reverse[0])) {
    throw new Error('Require only the dedicated tcp:8082 reverse mapping');
  }
  const lookup = (family, address) => spawnSync('adb', ['-s', serial, 'shell', 'ip', family, 'route', 'get', address],
    {encoding: 'utf8', timeout: 10000});
  verifyNetworkIsolation({
    airplane: adb('shell', 'settings', 'get', 'global', 'airplane_mode_on'),
    wifi: adb('shell', 'settings', 'get', 'global', 'wifi_on'),
    interfaces: adb('shell', 'ifconfig', '-a'),
    addresses: adb('shell', 'ip', '-o', 'addr', 'show'),
    globalAddresses: adb('shell', 'ip', '-o', 'addr', 'show', 'scope', 'global'),
    connectivity: adb('shell', 'dumpsys', 'connectivity'),
    routeTables: ['-4', '-6'].map(family => adb('shell', 'ip', family, 'route', 'show', 'table', 'all')),
    policies: ['-4', '-6'].map(family => adb('shell', 'ip', family, 'rule', 'show')),
    lookups: [lookup('-4', '192.0.2.1'), lookup('-6', '2001:db8::1')],
  });
}

function appPids() {
  const value = adb('shell', 'ps', '-A', '-o', 'PID,NAME');
  return [...value.matchAll(/^\s*(\d+)\s+com\.anonymous\.yourFitnessPlan\s*$/gm)].map(match => match[1]);
}

function validateReport({ok, results, message}) {
  if (!ok) throw new Error(message || 'Native migration failed');
  const expected = [
    {from: 1, to: 3, templates: 3, outbox: 4, uploads: 0, baselines: 0, rollback: true, idempotent: true},
    {from: 2, to: 3, templates: 5, outbox: 6, uploads: 4, baselines: 1, rollback: true, idempotent: true},
  ];
  if (JSON.stringify(results) !== JSON.stringify(expected)) throw new Error('Unexpected native migration report');
}

async function main() {
  const nonce = process.env.EXPO_PUBLIC_STAGE_4D1_RUN;
  if (process.argv.slice(2).join(' ') !== '--device emulator-5556' || !/^[a-f0-9]{32}$/.test(nonce)) {
    throw new Error('Require --device emulator-5556 and an explicit EXPO_PUBLIC_STAGE_4D1_RUN nonce');
  }
  verifyDevice();
  if (appPids().length) throw new Error('Stop the development package on emulator-5556 before the isolated launch');
  await requestManifest(nonce);
  verifyDevice();
  if (appPids().length) throw new Error('Development package started during preflight');

  const uri = 'myapp://expo-development-client/?url=' + encodeURIComponent(metro);
  const launch = adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', uri, '-p', app);
  if (!/^Status: ok\s*$/m.test(launch)) throw new Error('Standalone development client launch failed');

  let pid;
  for (let attempt = 0; attempt < 90; attempt++) {
    const pids = appPids();
    if (pids.length > 1 || (pid && pids[0] !== pid)) throw new Error('Android runtime identity changed or is ambiguous');
    if (pids.length === 1) {
      pid = pids[0];
      const output = adb('logcat', '-d', '--pid=' + pid, '-s', 'ReactNativeJS:I');
      const reports = output.split(/\r?\n/).flatMap(line => {
        const data = line.match(/STAGE_4D1_NATIVE (\{.*\})/);
        if (!data) return [];
        const report = JSON.parse(data[1]);
        return report.nonce === nonce ? [report] : [];
      });
      if (reports.length > 1) throw new Error('Ambiguous native migration reports');
      if (reports.length === 1) {
        verifyDevice();
        validateReport(reports[0]);
        console.log(JSON.stringify(reports[0].results, null, 2));
        return;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('No report from the standalone runtime. Inspect the emulator before retrying.');
}

module.exports = {verifyManifest, validateReport, verifyDevice};
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
