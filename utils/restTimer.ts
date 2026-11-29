import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import * as Notifications from "expo-notifications";
import * as Haptics from "expo-haptics";

export const REST_TIMER_KEY = "rest_timer_v2";
const LEGACY_KEY = "rest_timer_end_time";
const PREFIX = "workout-rest:";
type Timer = { id: string; deadline: number; notificationId: string; status: "active" | "completed" | "cancelled" };
type Snapshot = { running: boolean; remaining: number };
type Saved = { version: 2; timer: Timer | null; cancellations: string[] };

function isLegacyRestNotification(content: Notifications.NotificationContent) {
  return content.categoryIdentifier === "alarm" && content.title === "Rest Over! 💪"
    && content.body === "Time to get back to it.";
}

function trace(event: string, details: Record<string, unknown>) {
  if (__DEV__) console.info("[rest-timer]", { event, jsNow: Date.now(), ...details });
}

// Native work belongs to one controller across route instances. Unmounting
// detaches UI work while an uncancelled rest continues through navigation.
export class RestTimerController {
  private timer: Timer | null = null;
  private cancellations = new Set<string>();
  private listeners = new Map<symbol, (state: Snapshot) => void>();
  private owner: symbol | null = null;
  private revision = 0;
  private serial = 0;
  private frame: number | null = null;
  private appSubscription: ReturnType<typeof AppState.addEventListener> | null = null;
  private hydration: Promise<void> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private state: Snapshot = { running: false, remaining: 0 };

  snapshot = () => this.state;

  // The foreground handler must not present an obsolete timer's delayed alarm.
  // Background delivery remains native; cancellation/ownership cleanup handles it.
  shouldPresentNotification = async (request: Notifications.NotificationRequest) => {
    const owned = request.identifier.startsWith(PREFIX);
    if (!owned) return !isLegacyRestNotification(request.content);
    await this.restore();
    const timer = this.timer;
    // Flush a frame-stalled display against the same wall clock before showing
    // the matching native alert. Completion haptics remain generation guarded.
    if (timer?.notificationId === request.identifier) this.tick();
    const present = timer?.notificationId === request.identifier && timer.status !== "cancelled"
      && timer.deadline <= Date.now();
    trace("received", { notificationId: request.identifier, activeId: timer?.id,
      deadline: timer?.deadline, remainingMs: timer ? timer.deadline - Date.now() : null,
      nativeTrigger: request.trigger, present });
    return present;
  };

  subscribe(owner: symbol, listener: (state: Snapshot) => void) {
    this.listeners.set(owner, listener);
    this.owner = owner;
    listener(this.state);
    if (!this.appSubscription) {
      this.appSubscription = AppState.addEventListener("change", state => {
        if (state === "active") { this.tick(); void this.retryCancellations(); }
      });
    }
    void this.restore().then(() => this.retryCancellations());
    this.tick();
    return () => {
      this.listeners.delete(owner);
      if (this.owner === owner) this.owner = [...this.listeners.keys()].pop() ?? null;
      if (!this.listeners.size) {
        this.clearFrame();
        this.appSubscription?.remove();
        this.appSubscription = null;
      }
    };
  }

  private clearFrame() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private publish() {
    this.state = {
      running: this.timer?.status === "active",
      remaining: this.timer?.status === "active" ? Math.max(0, this.timer.deadline - Date.now()) : 0,
    };
    this.listeners.forEach(listener => listener(this.state));
  }

  private tick = () => {
    this.clearFrame();
    if (this.timer?.status === "active" && this.timer.deadline <= Date.now()) {
      // Natural completion deliberately leaves the native alert intact.
      this.timer.status = "completed";
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      void this.persist();
    }
    this.publish();
    if (this.timer?.status === "active" && this.listeners.size) this.frame = requestAnimationFrame(this.tick);
  };

  // Snapshot at execution time: old cleanup cannot overwrite a replacement.
  // Failed writes do not poison the queue.
  private persist() {
    const write = this.writes.then(async () => {
      const saved: Saved = { version: 2, timer: this.timer?.status !== "cancelled" ? this.timer : null, cancellations: [...this.cancellations] };
      await AsyncStorage.setItem(REST_TIMER_KEY, JSON.stringify(saved));
      await AsyncStorage.removeItem(LEGACY_KEY);
    });
    this.writes = write.catch(error => console.warn("Rest timer persistence failed", error));
    return this.writes;
  }

  private async cancelNotification(id: string) {
    try {
      await Notifications.cancelScheduledNotificationAsync(id);
      this.cancellations.delete(id);
    } catch (error) {
      this.cancellations.add(id);
      console.warn("Rest timer notification cancellation failed", error);
    }
  }

  private async retryCancellations() {
    if (!this.cancellations.size) return;
    await Promise.all([...this.cancellations].map(id => this.cancelNotification(id)));
    await this.persist();
  }

  private current(timer: Timer) { return this.timer === timer && timer.status === "active"; }

  private async schedule(timer: Timer, requestPermission: boolean) {
    try {
      let permission = await Notifications.getPermissionsAsync();
      if (!this.current(timer)) return;
      if (permission.status !== "granted" && requestPermission) {
        permission = await Notifications.requestPermissionsAsync();
        if (!this.current(timer)) return;
      }
      if (permission.status !== "granted" || timer.deadline <= Date.now()) {
        trace("schedule-skipped", { id: timer.id, deadline: timer.deadline, permission: permission.status });
        return;
      }
      const id = await Notifications.scheduleNotificationAsync({
        identifier: timer.notificationId,
        content: { title: "Rest Over! 💪", body: "Time to get back to it.", sound: true, categoryIdentifier: "alarm", data: { restTimerId: timer.id, deadline: timer.deadline } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(timer.deadline), channelId: "timer" },
      });
      trace("scheduled", { notificationId: id, deadline: timer.deadline, remainingMs: timer.deadline - Date.now(), triggerType: "date" });
      if (timer.status === "cancelled") {
        this.cancellations.add(id);
        await this.cancelNotification(id);
        await this.persist();
      }
    } catch (error) {
      console.warn("Rest timer notification scheduling failed", error);
      if (timer.status === "cancelled") {
        this.cancellations.add(timer.notificationId);
        await this.cancelNotification(timer.notificationId);
        await this.persist();
      }
    }
  }

  start = async (owner: symbol | null, durationMs: number) => {
    if (!owner || owner !== this.owner || this.timer?.status === "active" || !Number.isFinite(durationMs) || durationMs <= 0) return;
    ++this.revision;
    const previous = this.timer;
    if (previous) {
      // Inexact Android alarms can outlive JS completion. A subsequent rest
      // must not inherit that older rest's late banner/sound, even in background.
      previous.status = "cancelled";
      this.cancellations.add(previous.notificationId);
    }
    const id = `${PREFIX}${Date.now()}:${++this.serial}:${Math.random().toString(36).slice(2)}`;
    const timer: Timer = { id, deadline: Date.now() + durationMs, notificationId: id, status: "active" };
    this.timer = timer;
    trace("start", { id, deadline: timer.deadline, durationMs });
    this.tick(); // Synchronous activation blocks repeated taps.
    if (previous) void this.cancelNotification(previous.notificationId).then(() => this.persist());
    await this.restore();
    if (!this.current(timer)) return;
    await this.persist(); // Persist ownership before handing work to the OS.
    if (!this.current(timer)) return;
    await this.schedule(timer, true);
  };

  cancel = async (owner: symbol | null) => {
    if (!owner || owner !== this.owner) return;
    ++this.revision; // Invalidates a restore whose storage read is pending.
    const timer = this.timer;
    if (timer) {
      timer.status = "cancelled";
      this.cancellations.add(timer.notificationId);
    }
    this.timer = null;
    trace("cancel", { id: timer?.id });
    this.clearFrame();
    this.publish();
    const nativeCleanup = timer ? this.cancelNotification(timer.notificationId) : Promise.resolve();
    await this.restore();
    await this.persist(); // Store a tombstone even when native cleanup rejects.
    await nativeCleanup;
    await this.retryCancellations();
    await this.persist();
  };

  private restore() {
    if (!this.hydration) this.hydration = this.hydrate();
    return this.hydration;
  }

  private async hydrate() {
    const revision = this.revision;
    const valid = () => revision === this.revision;
    try {
      const raw = await AsyncStorage.getItem(REST_TIMER_KEY);
      let saved: Saved | null = null;
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed?.version === 2 && Array.isArray(parsed.cancellations)) saved = parsed;
        } catch { /* Discard invalid storage. */ }
      }
      const legacy = raw ? null : await AsyncStorage.getItem(LEGACY_KEY);
      let scheduled: Awaited<ReturnType<typeof Notifications.getAllScheduledNotificationsAsync>> = [];
      try { scheduled = await Notifications.getAllScheduledNotificationsAsync(); }
      catch (error) { console.warn("Rest timer notification lookup failed", error); }
      const candidate = saved?.timer;
      const persisted = candidate && typeof candidate.id === "string" && candidate.id.startsWith(PREFIX)
        && typeof candidate.notificationId === "string" && candidate.notificationId.startsWith(PREFIX)
        && Number.isFinite(candidate.deadline) && candidate.status !== "cancelled" ? candidate : null;
      const deadline = persisted?.deadline ?? Number(legacy);
      if (valid() && Number.isFinite(deadline) && deadline > Date.now()) {
        const id = persisted?.id ?? `${PREFIX}${Date.now()}:${++this.serial}:migration`;
        this.timer = { id, deadline, notificationId: persisted?.notificationId ?? id, status: "active" };
      } else if (valid() && persisted && deadline <= Date.now()) {
        // Retain ownership until the OS has delivered its completion alert.
        this.timer = { ...persisted, status: "completed" };
      }
      const active = this.timer;
      // This list is explicit ownership, including migrated legacy UUIDs.
      for (const id of saved?.cancellations ?? []) if (typeof id === "string") this.cancellations.add(id);
      if (!valid() && persisted && persisted.notificationId !== active?.notificationId) this.cancellations.add(persisted.notificationId);
      for (const notification of scheduled) {
        // Legacy notifications had this content/category but no ownership data.
        // A pre-fix Stop removed its storage key but left the native UUID alarm.
        // Recognize that exact legacy content even when the key is already gone.
        const legacyOwned = isLegacyRestNotification(notification.content);
        const naturallyExpired = valid() && deadline <= Date.now()
          && (persisted?.notificationId === notification.identifier || (!!legacy && legacyOwned));
        if ((notification.identifier.startsWith(PREFIX) || legacyOwned) && notification.identifier !== active?.notificationId && !naturallyExpired) this.cancellations.add(notification.identifier);
      }
      this.tick();
      await this.persist();
      await this.retryCancellations();
      if (!valid() || !active || !this.current(active)) return;
      if (!scheduled.some(notification => notification.identifier === active.notificationId)) await this.schedule(active, false);
    } catch (error) { console.warn("Rest timer restoration failed", error); }
  }
}

export const restTimer = new RestTimerController();
