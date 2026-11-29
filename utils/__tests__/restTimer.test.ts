import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import * as Notifications from "expo-notifications";
import * as Haptics from "expo-haptics";
import { RestTimerController, REST_TIMER_KEY } from "../restTimer";

jest.mock("@react-native-async-storage/async-storage", () => ({ getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() }));
jest.mock("react-native", () => ({ AppState: { addEventListener: jest.fn() } }));
jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(), requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(), cancelScheduledNotificationAsync: jest.fn(),
  getAllScheduledNotificationsAsync: jest.fn(), SchedulableTriggerInputTypes: { DATE: "date" },
}));
jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Warning: "warning" } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
let storage: Map<string, string>;
let scheduled: Map<string, any>;
let frames: Map<number, FrameRequestCallback>;
let controllers: Array<() => void>;
let now: number;
let frameId: number;
let delivered: string[];

function mount(controller = new RestTimerController()) {
  const owner = Symbol("screen");
  const listener = jest.fn();
  const unmount = controller.subscribe(owner, listener);
  controllers.push(unmount);
  return { controller, owner, listener, unmount,
    start: (ms = 60_000) => controller.start(owner, ms), cancel: () => controller.cancel(owner) };
}
function advance(ms: number) {
  now += ms;
  for (const [id, request] of scheduled) {
    if (request.trigger.date.getTime() <= now) { delivered.push(id); scheduled.delete(id); }
  }
  const pending = [...frames.values()]; frames.clear();
  pending.forEach(callback => callback(now));
}
function activate() {
  const callbacks = jest.mocked(AppState.addEventListener).mock.calls;
  callbacks[callbacks.length - 1][1]("active");
}
beforeEach(() => {
  jest.resetAllMocks();
  storage = new Map(); scheduled = new Map(); frames = new Map(); controllers = [];
  now = 1_000_000; frameId = 0; delivered = [];
  jest.spyOn(Date, "now").mockImplementation(() => now);
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "info").mockImplementation(() => {});
  global.requestAnimationFrame = jest.fn(callback => { frames.set(++frameId, callback); return frameId; });
  global.cancelAnimationFrame = jest.fn(id => { frames.delete(id); });
  jest.mocked(AppState.addEventListener).mockReturnValue({ remove: jest.fn() });
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => storage.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => { storage.set(key, value); });
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async key => { storage.delete(key); });
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: "granted" } as any);
  jest.mocked(Notifications.requestPermissionsAsync).mockResolvedValue({ status: "denied" } as any);
  jest.mocked(Notifications.getAllScheduledNotificationsAsync).mockImplementation(async () => [...scheduled.values()]);
  jest.mocked(Notifications.scheduleNotificationAsync).mockImplementation(async request => { scheduled.set(request.identifier!, request); return request.identifier!; });
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockImplementation(async id => { scheduled.delete(id); });
  jest.mocked(Haptics.notificationAsync).mockResolvedValue();
});
afterEach(async () => { controllers.forEach(unmount => unmount()); await flush(); jest.restoreAllMocks(); });

it("cancels synchronously and never delivers at the original deadline", async () => {
  const timer = mount(); await timer.start();
  const cancelled = timer.cancel();
  expect(timer.controller.snapshot()).toEqual({ running: false, remaining: 0 });
  expect(frames.size).toBe(0);
  await cancelled; advance(60_000);
  expect(delivered).toEqual([]);
  expect(Haptics.notificationAsync).not.toHaveBeenCalled();
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).timer).toBeNull();
});

it("cancels again when a pending scheduler returns after Stop", async () => {
  const pending = deferred<string>();
  let request: any;
  jest.mocked(Notifications.scheduleNotificationAsync).mockImplementationOnce(value => { request = value; return pending.promise; });
  const timer = mount(); const starting = timer.start(); await flush();
  await timer.cancel();
  scheduled.set(request.identifier, request); pending.resolve(request.identifier);
  await starting; advance(60_000);
  expect(delivered).toEqual([]);
  expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenLastCalledWith(request.identifier);
});

it("blocks repeated starts before startup has resolved", async () => {
  const timer = mount(); await Promise.all([timer.start(), timer.start(), timer.start()]);
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
});

it("does not let pending old scheduling cancel or overwrite a replacement", async () => {
  const pending = deferred<string>(); let oldRequest: any;
  jest.mocked(Notifications.scheduleNotificationAsync).mockImplementationOnce(request => { oldRequest = request; return pending.promise; });
  const timer = mount(); const first = timer.start(); await flush();
  const cancellation = timer.cancel(); const second = timer.start(120_000);
  await Promise.all([cancellation, second]);
  const replacement = [...scheduled.keys()][0];
  scheduled.set(oldRequest.identifier, oldRequest); pending.resolve(oldRequest.identifier); await first;
  expect([...scheduled.keys()]).toEqual([replacement]);
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).timer.notificationId).toBe(replacement);
  advance(60_000); expect(delivered).toEqual([]);
  advance(60_000); expect(delivered).toEqual([replacement]);
});

it("old native cleanup cannot clear replacement persistence", async () => {
  const timer = mount(); await timer.start();
  const oldId = [...scheduled.keys()][0]; const cleanup = deferred<void>();
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockImplementationOnce(async id => { await cleanup.promise; scheduled.delete(id); });
  const cancelling = timer.cancel(); await timer.start(120_000);
  const replacement = JSON.parse(storage.get(REST_TIMER_KEY)!).timer;
  cleanup.resolve(); await cancelling;
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).timer).toEqual(replacement);
  expect(scheduled.has(oldId)).toBe(false);
  expect(scheduled.has(replacement.notificationId)).toBe(true);
});

it("does not restore a canceled timer after a controller reload", async () => {
  const first = mount(); await first.start(); await first.cancel(); first.unmount();
  const second = mount(); await flush();
  expect(second.controller.snapshot()).toEqual({ running: false, remaining: 0 });
  expect(scheduled.size).toBe(0);
});

it("preserves deadline and native ownership after navigation and reload", async () => {
  const first = mount(); await first.start(); first.unmount(); advance(20_000);
  const same = mount(first.controller); await flush();
  expect(same.controller.snapshot().remaining).toBe(40_000);
  same.unmount();
  const reloaded = mount(); await flush();
  expect(reloaded.controller.snapshot()).toEqual({ running: true, remaining: 40_000 });
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
});

it("does not reschedule on repeated foreground events and completes once", async () => {
  const timer = mount(); await timer.start();
  activate(); activate(); await flush();
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  advance(60_000); activate(); activate(); await flush();
  expect(delivered).toHaveLength(1);
  expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
  expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
});

it("retains the native alert if JS completes before native delivery", async () => {
  const timer = mount(); await timer.start(); now += 60_000; activate(); await flush();
  expect(scheduled.size).toBe(1);
  expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  advance(0); expect(delivered).toHaveLength(1);
});

it("migrates the old deadline and cancels only legacy timer notifications", async () => {
  storage.set("rest_timer_end_time", String(now + 45_000));
  scheduled.set("legacy", { identifier: "legacy", content: { title: "Rest Over! 💪", categoryIdentifier: "alarm", body: "Time to get back to it." } });
  scheduled.set("unrelated", { identifier: "unrelated", content: { body: "Other reminder" } });
  const timer = mount(); await flush();
  expect(timer.controller.snapshot().remaining).toBe(45_000);
  expect(storage.has("rest_timer_end_time")).toBe(false);
  expect(scheduled.has("legacy")).toBe(false);
  await timer.cancel();
  expect([...scheduled.keys()]).toEqual(["unrelated"]);
});

it("does not let a stale restore reactivate a canceled or replacement timer", async () => {
  const read = deferred<string | null>();
  jest.mocked(AsyncStorage.getItem).mockImplementationOnce(() => read.promise);
  const timer = mount(); const cancelling = timer.cancel(); const starting = timer.start(90_000);
  read.resolve(JSON.stringify({ version: 2, timer: { id: "workout-rest:old", notificationId: "workout-rest:old", deadline: now + 30_000 }, cancellations: [] }));
  await Promise.all([cancelling, starting]);
  expect(timer.controller.snapshot().remaining).toBe(90_000);
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).timer.deadline).toBe(now + 90_000);
});

it("rejects commands from stale mounted and unmounted screens", async () => {
  const first = mount(); await first.start(); const latest = mount(first.controller);
  await first.cancel(); expect(latest.controller.snapshot().running).toBe(true);
  first.unmount(); await first.cancel(); expect(latest.controller.snapshot().running).toBe(true);
  await latest.cancel(); latest.unmount(); await latest.start();
  expect(latest.controller.snapshot().running).toBe(false);
});

it("keeps startup alive across unmount without updating detached UI", async () => {
  const permission = deferred<any>();
  jest.mocked(Notifications.getPermissionsAsync).mockReturnValueOnce(permission.promise);
  const first = mount(); const starting = first.start(); await flush(); first.unmount();
  const count = first.listener.mock.calls.length;
  permission.resolve({ status: "granted" }); await starting;
  const next = mount(first.controller); await flush();
  expect(first.listener).toHaveBeenCalledTimes(count);
  expect(next.controller.snapshot().running).toBe(true);
  expect(scheduled.size).toBe(1);
});

it.each(["denied", "permission failure", "schedule failure", "lookup failure"])("remains controllable after %s", async failure => {
  if (failure === "denied") jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: "denied" } as any);
  if (failure === "permission failure") jest.mocked(Notifications.getPermissionsAsync).mockRejectedValue(new Error("permission"));
  if (failure === "schedule failure") jest.mocked(Notifications.scheduleNotificationAsync).mockRejectedValue(new Error("schedule"));
  if (failure === "lookup failure") jest.mocked(Notifications.getAllScheduledNotificationsAsync).mockRejectedValue(new Error("lookup"));
  const timer = mount(); await timer.start(); expect(timer.controller.snapshot().running).toBe(true);
  await timer.cancel(); expect(timer.controller.snapshot().running).toBe(false);
  await timer.start(); expect(timer.controller.snapshot().running).toBe(true);
});

it("persists cancellation after native failure and retries on activation", async () => {
  const timer = mount(); await timer.start();
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockRejectedValue(new Error("native failure"));
  await timer.cancel();
  const saved = JSON.parse(storage.get(REST_TIMER_KEY)!);
  expect(saved.timer).toBeNull(); expect(saved.cancellations).toHaveLength(1);
  expect(timer.controller.snapshot().running).toBe(false);
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockImplementation(async id => { scheduled.delete(id); });
  activate(); await flush(); advance(60_000);
  expect(delivered).toEqual([]);
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).cancellations).toEqual([]);
});

it("cancels during permission requests without scheduling an alert", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: "denied" } as any);
  const permission = deferred<any>();
  jest.mocked(Notifications.requestPermissionsAsync).mockReturnValueOnce(permission.promise);
  const timer = mount(); const starting = timer.start(); await flush();
  await timer.cancel(); permission.resolve({ status: "granted" }); await starting;
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});

it("does not revive a stale restore after cancellation without a replacement", async () => {
  const read = deferred<string | null>();
  jest.mocked(AsyncStorage.getItem).mockImplementationOnce(() => read.promise);
  const timer = mount(); const cancelling = timer.cancel();
  read.resolve(JSON.stringify({ version: 2, timer: { id: "workout-rest:old", notificationId: "workout-rest:old", deadline: now + 30_000 }, cancellations: [] }));
  await cancelling;
  expect(timer.controller.snapshot().running).toBe(false);
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).timer).toBeNull();
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});

it("persists ownership before a native scheduler receives work", async () => {
  const write = deferred<void>();
  const timer = mount(); await flush();
  jest.mocked(AsyncStorage.setItem).mockImplementationOnce(async (key, value) => { await write.promise; storage.set(key, value); });
  const starting = timer.start(); await flush();
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  const cancelling = timer.cancel(); const replacement = timer.start(90_000);
  write.resolve(); await Promise.all([starting, cancelling, replacement]);
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).timer.deadline).toBe(now + 90_000);
});

it("retries durable cancellation ownership after reload without reviving the timer", async () => {
  const timer = mount(); await timer.start();
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockRejectedValue(new Error("native failure"));
  await timer.cancel(); timer.unmount();
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockImplementation(async id => { scheduled.delete(id); });
  const reloaded = mount(); await flush();
  expect(reloaded.controller.snapshot().running).toBe(false);
  expect(scheduled.size).toBe(0);
});

it("preserves a naturally expired native notification during reload", async () => {
  const timer = mount(); await timer.start(); timer.unmount(); now += 60_000;
  const reloaded = mount(); await flush();
  expect(reloaded.controller.snapshot().running).toBe(false);
  expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  advance(0); expect(delivered).toHaveLength(1);
});

it("recovers from persistence failures without leaving a stuck running timer", async () => {
  jest.mocked(AsyncStorage.setItem).mockRejectedValue(new Error("storage unavailable"));
  const timer = mount(); await timer.start(); await timer.cancel();
  expect(timer.controller.snapshot().running).toBe(false);
  advance(60_000); expect(delivered).toEqual([]);
});

it("retains completed ownership across repeated reloads before native delivery", async () => {
  const first = mount(); await first.start(); now += 60_000; activate(); await flush(); first.unmount();
  const second = mount(); await flush(); second.unmount();
  mount(); await flush();
  expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
  advance(0); expect(delivered).toHaveLength(1);
});

it("retains explicit legacy UUID cancellation ownership after migration failures", async () => {
  storage.set("rest_timer_end_time", String(now + 45_000));
  scheduled.set("legacy-uuid", { identifier: "legacy-uuid", content: { title: "Rest Over! 💪", categoryIdentifier: "alarm", body: "Time to get back to it." } });
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockRejectedValue(new Error("native failure"));
  const first = mount(); await flush(); first.unmount();
  expect(JSON.parse(storage.get(REST_TIMER_KEY)!).cancellations).toContain("legacy-uuid");
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockImplementation(async id => { scheduled.delete(id); });
  mount(); await flush();
  expect(scheduled.has("legacy-uuid")).toBe(false);
});

it.each([30_000, 60_000])("uses exactly the countdown deadline for a %i ms native alarm", async duration => {
  const permission = deferred<any>();
  jest.mocked(Notifications.getPermissionsAsync).mockReturnValueOnce(permission.promise);
  const timer = mount(); const starting = timer.start(duration); await flush();
  now += 1_234; permission.resolve({ status: "granted" }); await starting;
  const request = jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[0][0];
  expect(request.trigger).toEqual({ type: "date", date: new Date(1_000_000 + duration), channelId: "timer" });
  expect(timer.controller.snapshot().remaining).toBe(duration); // Last frame preceded the permission delay.
  advance(duration - 1_234 - 1);
  expect(delivered).toEqual([]);
  expect(timer.controller.snapshot().remaining).toBe(1);
  advance(1);
  expect(delivered).toHaveLength(1);
  expect(timer.controller.snapshot().running).toBe(false);
});

it("cleans up legacy orphan alarms without their deleted AsyncStorage key", async () => {
  scheduled.set("old-uuid", { identifier: "old-uuid", content: { title: "Rest Over! 💪", categoryIdentifier: "alarm", body: "Time to get back to it." } });
  scheduled.set("unrelated", { identifier: "unrelated", content: { title: "Other", categoryIdentifier: "alarm", body: "Time to get back to it." } });
  mount(); await flush();
  expect([...scheduled.keys()]).toEqual(["unrelated"]);
});

it("suppresses obsolete foreground alarms but presents the current timer at zero", async () => {
  const timer = mount(); await timer.start(30_000);
  const old = [...scheduled.values()][0];
  expect(await timer.controller.shouldPresentNotification(old)).toBe(false);
  await timer.cancel(); await timer.start(60_000);
  const current = [...scheduled.values()][0];
  now += 30_000;
  expect(await timer.controller.shouldPresentNotification(old)).toBe(false);
  expect(await timer.controller.shouldPresentNotification(current)).toBe(false);
  now += 30_000;
  expect(await timer.controller.shouldPresentNotification(current)).toBe(true);
});

it("leaves unrelated foreground notifications unchanged and blocks old legacy alarms", async () => {
  const timer = mount(); await flush();
  expect(await timer.controller.shouldPresentNotification({ identifier: "other", content: { title: "Reminder" } } as any)).toBe(true);
  expect(await timer.controller.shouldPresentNotification({ identifier: "legacy", content: { title: "Rest Over! 💪", categoryIdentifier: "alarm", body: "Time to get back to it." } } as any)).toBe(false);
});

it("removes a completed timer's delayed native alarm before a subsequent rest", async () => {
  const timer = mount(); await timer.start(30_000);
  const oldId = [...scheduled.keys()][0];
  // Model Android's inexact delivery: JS reaches zero, but the OS alarm is pending.
  now += 30_000; activate(); await flush();
  expect(timer.controller.snapshot().running).toBe(false);
  expect(scheduled.has(oldId)).toBe(true);
  await timer.start(60_000);
  expect(scheduled.has(oldId)).toBe(false);
  expect(scheduled.size).toBe(1);
  now += 22_500;
  expect(timer.controller.snapshot().running).toBe(true);
  expect(await timer.controller.shouldPresentNotification({ identifier: oldId, content: {} } as any)).toBe(false);
});

it("synchronizes the displayed countdown before presenting native completion", async () => {
  const timer = mount(); await timer.start(30_000);
  const request = [...scheduled.values()][0];
  // Simulate missed animation frames while native time advances.
  now += 30_000;
  expect(timer.controller.snapshot().remaining).toBe(30_000);
  expect(await timer.controller.shouldPresentNotification(request)).toBe(true);
  expect(timer.controller.snapshot()).toEqual({ running: false, remaining: 0 });
  expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
});
