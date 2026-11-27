import {useCallback, useEffect, useRef, useState} from "react";
import {AppState} from "react-native";
import {useFocusEffect} from "expo-router";
import {useAuth} from "@/context/authContext";
import {CreationDraftStore, InvalidCreationDraft} from "@/services/creationDraftStore";
import {attemptRecoveryPersistence} from "@/services/workoutRecovery";

const debounceMs = 350;
type RecoveryBlock = "stale" | "deleted";
type Status<T> = {kind: "loading" | "ready" | "invalid" | "unavailable"} |
  {kind: "offer"; values: T} | {kind: "blocked"; reason: RecoveryBlock};
type Editor = {
  restore: () => void;
  discard: () => Promise<boolean>;
  continueWithoutRecovery: () => void;
  flush: () => void;
  committed: () => Promise<void>;
  changed: () => void;
};

export function useCreationDraft<T extends object>(
  ownerId: string | undefined,
  initial: T,
  store: CreationDraftStore<T>,
  hasCommitted: (ownerId: string, values: T) => Promise<boolean>,
  form: {getValues: () => T; reset: (values: T) => void; subscribe: (changed: () => void) => () => void},
  checkRecovery?: (values: T, restoring: boolean) => Promise<RecoveryBlock | undefined>,
) {
  const {sessionKey, isCurrentSession} = useAuth();
  const [status, setStatus] = useState<Status<T>>({kind: "loading"});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [warning, setWarning] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const editor = useRef<Editor | null>(null);
  const latestForm = useRef(form);
  latestForm.current = form;
  useFocusEffect(useCallback(() => () => editor.current?.flush(), []));

  useEffect(() => {
    if (!ownerId) return;
    const writer = store.open(ownerId, () => isCurrentSession(ownerId, sessionKey));
    const baseline = JSON.stringify(store.project(initial));
    let lastRequested = baseline;
    let active = true, ready = false, sealed = false, clearing = false, backupEnabled = true;
    let generation = 0, request = 0;
    let recovered: T | null = null;
    let checking = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => active && writer.current();
    const stopTimer = () => { clearTimeout(timer); timer = undefined; };
    const warn = (message?: string) => { if (current()) setWarning(message); };
    const capture = (flush: boolean) => {
      if (!ready || sealed || clearing || !writer.current()) return;
      try {
        const values = store.project(latestForm.current.getValues());
        const snapshot = JSON.stringify(values);
        if (current()) setDirty(snapshot !== baseline);
        if (!flush || !backupEnabled || snapshot === lastRequested) return;
        const pending = writer.write(snapshot === baseline ? null : values);
        lastRequested = snapshot;
        const ticket = ++request;
        void pending.then(() => {
          if (ticket === request) warn();
        }, () => {
          if (ticket !== request) return;
          lastRequested = "";
          warn("Automatic backup failed. Your edits are still open.");
        });
      } catch {
        if (current()) setDirty(true);
        if (flush) warn("Some in-progress changes could not be backed up yet.");
      }
    };
    const flush = () => { stopTimer(); capture(true); };
    const clear = async (committed: boolean) => {
      if (!current() || clearing || checking || sealed) return false;
      stopTimer();
      generation++;
      request++;
      clearing = true;
      sealed = committed;
      setBusy(true);
      if (committed) setDirty(false);
      try {
        if (backupEnabled) await attemptRecoveryPersistence(writer.write(null));
        if (!current()) return false;
        lastRequested = baseline;
        if (!committed) {
          latestForm.current.reset(initial);
          ready = true;
          setDirty(false);
          setStatus({kind: "ready"});
        }
        warn();
        return true;
      } catch {
        if (!committed) {
          lastRequested = "";
          warn("Could not discard the draft. Try again.");
        }
        return false;
      } finally {
        clearing = false;
        if (current()) setBusy(false);
      }
    };
    const changed = () => {
      if (!ready || clearing || sealed || !current()) return;
      const ticket = generation;
      // RHF subscriptions can fire midway through a field-array operation.
      void Promise.resolve().then(() => { if (current() && ticket === generation) capture(false); });
      stopTimer();
      timer = setTimeout(flush, debounceMs);
    };
    editor.current = {
      changed,
      flush,
      committed: async () => { await clear(true); },
      discard: () => clear(false),
      continueWithoutRecovery: () => {
        if (!current() || ready || clearing) return;
        backupEnabled = false;
        ready = true;
        setStatus({kind: "ready"});
        warn("Automatic backup is unavailable for this form.");
      },
      restore: async () => {
        if (!current() || !recovered || clearing || checking || ready) return;
        const values = recovered;
        if (checkRecovery) {
          checking = true;
          setBusy(true);
          try {
            const reason = await attemptRecoveryPersistence(checkRecovery(values, true), 2000);
            if (!current()) return;
            if (reason) {
              recovered = null;
              setStatus({kind: "blocked", reason});
              return;
            }
          } catch {
            if (current()) setStatus({kind: "unavailable"});
            return;
          } finally {
            checking = false;
            if (current()) setBusy(false);
          }
        }
        latestForm.current.reset(values);
        lastRequested = JSON.stringify(values);
        ready = true;
        setDirty(true);
        setStatus({kind: "ready"});
      },
    };

    const unsubscribe = latestForm.current.subscribe(changed);
    const appState = AppState?.addEventListener?.("change", next => {
      if (next !== "active" || lastRequested === "") flush();
    });
    setStatus({kind: "loading"});
    setWarning(undefined);
    void (async () => {
      try {
        const values = await attemptRecoveryPersistence(writer.load(), 2000);
        if (!current()) return;
        if (values) {
          // A process may die after SQLite commits but before the tombstone.
          const committed = await attemptRecoveryPersistence(hasCommitted(ownerId, values), 2000);
          if (!current()) return;
          if (!committed) {
            const reason = checkRecovery
              ? await attemptRecoveryPersistence(checkRecovery(values, false), 2000) : undefined;
            if (!current()) return;
            if (reason) {
              setStatus({kind: "blocked", reason});
              return;
            }
            recovered = values;
            setStatus({kind: "offer", values});
            return;
          }
          await attemptRecoveryPersistence(writer.write(null), 2000);
          if (!current()) return;
        }
        ready = true;
        setStatus({kind: "ready"});
      } catch (error) {
        if (current()) setStatus({kind: error instanceof InvalidCreationDraft ? "invalid" : "unavailable"});
      }
    })();
    return () => {
      active = false;
      unsubscribe();
      appState?.remove();
      flush();
      editor.current = null;
    };
  }, [ownerId, initial, store, hasCommitted, sessionKey, isCurrentSession, attempt, checkRecovery]);

  return {
    status, dirty, busy, warning, saving,
    changed: () => editor.current?.changed(),
    flush: () => editor.current?.flush(),
    restore: () => editor.current?.restore(),
    discard: () => editor.current?.discard() ?? Promise.resolve(false),
    continueWithoutRecovery: () => editor.current?.continueWithoutRecovery(),
    retry: () => setAttempt(value => value + 1),
    onSaveStart: () => { setSaving(true); editor.current?.flush(); },
    onSaveEnd: () => setSaving(false),
    onCommitted: () => editor.current?.committed(),
  };
}
