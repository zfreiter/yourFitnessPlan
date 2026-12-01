/** @jest-environment node */
const startVerification = require('../../scripts/android-committed-save-fixture.cjs');
const {main} = require('../../scripts/verify-android-committed-save.cjs');
const {parseTarget, selectRuntime, verifyDevice} = require('../../scripts/disposable-workout-verification-target.cjs');
const runtime = globalThis as any;
let previous: Record<string, {present: boolean; value: unknown}>;

beforeEach(() => {
  previous = Object.fromEntries(['__DEV__', '__r', '__androidCommittedSaveVerification'].map(key =>
    [key, {present: Object.prototype.hasOwnProperty.call(runtime, key), value: runtime[key]}]));
});
afterEach(() => {
  for (const [key, original] of Object.entries(previous)) {
    if (original.present) runtime[key] = original.value;
    else delete runtime[key];
  }
});

it('rejects production invocation before accessing any modules or changing the result', () => {
  const modules = jest.fn();
  runtime.__DEV__ = false;
  runtime.__r = Object.assign(() => {}, {getModules: modules});
  const existing = runtime.__androidCommittedSaveVerification = {state: 'preserved'};
  expect(() => startVerification()).toThrow('development runtime required');
  expect(modules).not.toHaveBeenCalled();
  expect(runtime.__androidCommittedSaveVerification).toBe(existing);
});

it('requires an explicit Metro development runtime', () => {
  runtime.__DEV__ = true;
  delete runtime.__r;
  expect(() => startVerification()).toThrow('development runtime required');
});

it('does not restart a running fixture after a transport timeout', () => {
  const modules = jest.fn();
  runtime.__DEV__ = true;
  runtime.__r = Object.assign(() => {}, {getModules: modules});
  const running = runtime.__androidCommittedSaveVerification = {state: 'running'};
  expect(() => startVerification()).toThrow('already running');
  expect(modules).not.toHaveBeenCalled();
  expect(runtime.__androidCommittedSaveVerification).toBe(running);
});

it('does not load the renderer entry in production', () => {
  runtime.__DEV__ = false;
  expect(() => require('../../scripts/android-committed-save-renderer-entry.js')).toThrow('development-only');
});

const targetArgs = ['--device', 'emulator-5560', '--avd', 'WorkoutVerification-Test',
  '--metro-port', '8090', '--target', 'disposable-1'];

it('rejects missing and protected targets before ADB, Metro, or fixture access', async () => {
  const dependencies = {verifyDevice: jest.fn(), fetch: jest.fn(), run: jest.fn()};
  await expect(main([], dependencies)).rejects.toThrow('Require explicit');
  for (const serial of ['emulator-5554', 'emulator-5556', 'emulator-5558']) {
    await expect(main(targetArgs.map(arg => arg === 'emulator-5560' ? serial : arg), dependencies))
      .rejects.toThrow('Require explicit');
  }
  Object.values(dependencies).forEach(mock => expect(mock).not.toHaveBeenCalled());
});

it('blocks a mismatched AVD before reading mappings or network state', () => {
  const exec = jest.fn().mockReturnValueOnce('device').mockReturnValueOnce('DifferentAVD');
  expect(() => verifyDevice(parseTarget(targetArgs), {exec})).toThrow('Disposable AVD identity');
  expect(exec).toHaveBeenCalledTimes(2);
  expect(exec).toHaveBeenLastCalledWith('adb', ['-s', 'emulator-5560', 'shell', 'getprop', 'ro.boot.qemu.avd_name'], expect.any(Object));
});

it('requires a unique explicit loopback inspector target', () => {
  const target = parseTarget(targetArgs);
  const entry = {appId: target.appId, description: 'React Native Bridgeless [C++ connection]',
    id: target.targetId, webSocketDebuggerUrl: 'ws://127.0.0.1:8090/inspector/debug?device=disposable'};
  expect(selectRuntime([entry], target)).toBe(entry);
  expect(() => selectRuntime([entry, {...entry, id: 'other'}], target)).toThrow('exactly');
  expect(() => selectRuntime([{...entry, id: 'other'}], target)).toThrow('explicitly selected');
  expect(() => selectRuntime([{...entry, webSocketDebuggerUrl: 'ws://127.0.0.1:8081/inspector/debug'}], target)).toThrow('outside');
});
