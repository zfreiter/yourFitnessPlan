const {execFileSync, spawnSync} = require('node:child_process');
const {verifyNetworkIsolation} = require('./android-template-migration/network-isolation.cjs');

const appId = 'com.anonymous.yourFitnessPlan';

function parseTarget(args, {ownerRequired = false, statusAllowed = false} = {}) {
  const [deviceFlag, serial, avdFlag, avd, portFlag, port, targetFlag, targetId, ...rest] = args;
  const owner = ownerRequired && rest[0] === '--owner' ? rest.splice(0, 2)[1] : undefined;
  const status = statusAllowed && rest.length === 1 && rest[0] === '--status';
  if (deviceFlag !== '--device' || !/^emulator-\d{4,5}$/.test(serial) ||
      ['emulator-5554', 'emulator-5556', 'emulator-5558'].includes(serial) ||
      avdFlag !== '--avd' || !/^WorkoutVerification-[A-Za-z0-9-]+$/.test(avd) ||
      portFlag !== '--metro-port' || !/^\d{4,5}$/.test(port) || Number(port) <= 8082 || Number(port) > 65535 ||
      targetFlag !== '--target' || !/^[A-Za-z0-9_-]+$/.test(targetId) ||
      (ownerRequired && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(owner)) ||
      (rest.length && !status)) {
    throw new Error('Require explicit --device emulator-N --avd WorkoutVerification-NAME --metro-port PORT --target INSPECTOR_ID' +
      (ownerRequired ? ' --owner DISPOSABLE_UUID' : '') + (statusAllowed ? ' [--status]' : ''));
  }
  return {serial, avd, port, targetId, owner, status, appId, origin: `http://127.0.0.1:${port}`};
}

function verifyDevice(target, {exec = execFileSync, spawn = spawnSync, verifyIsolation = verifyNetworkIsolation} = {}) {
  const adb = (...args) => exec('adb', ['-s', target.serial, ...args], {encoding: 'utf8', timeout: 10000}).trim();
  if (adb('get-state') !== 'device' || adb('shell', 'getprop', 'ro.boot.qemu.avd_name') !== target.avd ||
      !adb('shell', 'pm', 'path', target.appId).startsWith('package:')) {
    throw new Error('Disposable AVD identity or development package could not be verified');
  }
  const reverse = adb('reverse', '--list').split(/\r?\n/);
  if (reverse.length !== 1 || !reverse[0].endsWith(` tcp:${target.port} tcp:${target.port}`)) {
    throw new Error('Require only the dedicated Metro ADB reverse mapping');
  }
  verifyIsolation({
    airplane: adb('shell', 'settings', 'get', 'global', 'airplane_mode_on'),
    wifi: adb('shell', 'settings', 'get', 'global', 'wifi_on'),
    interfaces: adb('shell', 'ifconfig', '-a'),
    addresses: adb('shell', 'ip', '-o', 'addr', 'show'),
    globalAddresses: adb('shell', 'ip', '-o', 'addr', 'show', 'scope', 'global'),
    connectivity: adb('shell', 'dumpsys', 'connectivity'),
    routeTables: ['-4', '-6'].map(family => adb('shell', 'ip', family, 'route', 'show', 'table', 'all')),
    policies: ['-4', '-6'].map(family => adb('shell', 'ip', family, 'rule', 'show')),
    lookups: [['-4', '192.0.2.1'], ['-6', '2001:db8::1']].map(([family, address]) =>
      spawn('adb', ['-s', target.serial, 'shell', 'ip', family, 'route', 'get', address], {encoding: 'utf8', timeout: 10000})),
  });
}

function selectRuntime(targets, target) {
  const candidates = targets.filter(entry => entry.appId === target.appId &&
    entry.description === 'React Native Bridgeless [C++ connection]');
  if (candidates.length !== 1 || candidates[0].id !== target.targetId) {
    throw new Error('Dedicated Metro must list exactly the explicitly selected Android runtime');
  }
  const url = new URL(candidates[0].webSocketDebuggerUrl);
  if (url.origin !== `ws://127.0.0.1:${target.port}` || url.pathname !== '/inspector/debug' || url.username || url.password) {
    throw new Error('Inspector is outside the dedicated loopback Metro server');
  }
  return candidates[0];
}

module.exports = {parseTarget, verifyDevice, selectRuntime};
