import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { UseFormReturn } from "react-hook-form";
import type { Workout } from "@/types/interfaces/types";
import { workoutService } from "@/services/workoutService";
import { workoutRecoveryStore, reconcileRecovery, attemptRecoveryPersistence, type WorkoutRecoveryWriter } from "@/services/workoutRecovery";

type Props = Pick<UseFormReturn<Workout>, "getValues" | "reset" | "subscribe"> & {
  scope: object; userId?: string; workout: Workout; isOwned: () => boolean;
  baseline: () => Workout; adoptBaseline: (workout: Workout) => void;
};
export function useWorkoutRecovery(props: Props) {
  const latest = useRef(props); latest.current = props;
  const writer = useRef<WorkoutRecoveryWriter | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{scope: object; ready: boolean; blocked: boolean; message: string | null; values?: Workout; notice?: string}>({scope: props.scope, ready: false, blocked: false, message: null});
  const notifyBlocked = useCallback((message: string, values?: Workout) => {
    if (writer.current) writer.current.blocked = true;
    setState(current => ({...current, blocked: true, message, values}));
  }, []);
  const markSettled = useCallback(() => setState(current => ({...current, blocked: false, message: null, values: undefined})), []);
  const reportWarning = useCallback((message: string) => setState(current => ({...current, message})), []);
  useEffect(() => {
    const {scope, userId, workout, getValues, reset, subscribe, isOwned, adoptBaseline} = props;
    let active = true, ready = false, scheduled = false;
    if (!userId || workout.user_id !== userId) return;
    const lease = workoutRecoveryStore.acquire(userId, workout.id);
    writer.current = lease;
    if (!lease) {
      setState({scope, ready: false, blocked: true, message: "This workout is already open in another editor. Close it there, then reopen this workout."});
      const unsubscribe = workoutRecoveryStore.whenAvailable(userId, workout.id, () => { if (active) setAttempt(value => value + 1); });
      return () => { active = false; unsubscribe(); };
    }
    const valid = () => active && isOwned();
    const message = (error: unknown) => { if (valid()) setState(current => ({...current, message: error instanceof Error ? error.message : "Local workout recovery is unavailable. Save your changes explicitly."})); };
    lease.onStorageError = () => message("Automatic backup failed. Your changes are still here; save explicitly or retry when the app is active.");
    lease.onStorageSuccess = () => { if (valid()) setState(current => current.blocked ? current : {...current, message: null}); };
    const capture = (generation = lease.generation) => {
      if (!ready || !active || !isOwned()) return;
      try { lease.capture(latest.current.baseline(), getValues(), generation); }
      catch { message("Some in-progress changes could not be backed up yet. Complete the edit or save explicitly."); }
    };
    const schedule = () => {
      if (scheduled || !ready) return;
      scheduled = true;
      const generation = lease.generation;
      void Promise.resolve().then(() => {
        scheduled = false; capture(generation);
        void lease.flush().catch(() => message("Automatic backup failed. Your changes are still here; save explicitly or retry when the app is active."));
      });
    };
    const unsubscribe = subscribe({formState: {values: true}, callback: schedule});
    const appState = AppState?.addEventListener?.("change", next => {
      if (next !== "active") { capture(); void lease.flush().catch(() => message("Automatic backup failed. Save your changes explicitly.")); }
      else if (lease.error) { capture(); void lease.flush().catch(() => message("Automatic backup is still unavailable. Save explicitly.")); }
    });
    const before = getValues();
    // Freeze before asynchronous reads: RHF objects are mutable.
    const beforeSnapshot = JSON.stringify(before);
    const initialWorkout = JSON.stringify(workout);
    void (async () => {
      try {
        const record = await attemptRecoveryPersistence(lease.load(), 2000);
        if (!valid()) return;
        if (record) {
          const committed = await workoutService.getWorkoutById(userId, workout.id);
          if (!valid()) return;
          if (JSON.stringify(getValues()) !== beforeSnapshot || JSON.stringify(latest.current.workout) !== initialWorkout) {
            lease.blocked = true;
            setState({scope, ready: true, blocked: true, message: "Stored progress was preserved because this workout changed while recovery was loading.", values: record.values});
            ready = true; return;
          }
          if (!committed) {
            lease.blocked = true;
            setState({scope, ready: false, blocked: true, message: "This workout is no longer available. Its stored progress has been preserved.", values: record.values});
            return;
          }
          const recovered = reconcileRecovery(record, committed);
          adoptBaseline(committed);
          if (!recovered) {
            lease.blocked = true;
            reset(committed);
            setState({scope, ready: true, blocked: true, message: "Stored progress conflicts with the saved workout and has been preserved for review. Review it below, or use Back and Discard Changes to remove it.", values: record.values});
            ready = true; return;
          }
          reset(recovered.values);
          ready = true;
          setState({scope, ready: true, blocked: false, message: null,
            ...(!recovered.cleared ? {notice: "Unsaved workout progress restored"} : {})});
          // Replace submission metadata only after read-only reconciliation.
          try { await attemptRecoveryPersistence(lease.settled(committed, recovered.values)); }
          catch { message("Progress was restored, but automatic backup is unavailable. Save explicitly."); }
        } else {
          ready = true;
          setState({scope, ready: true, blocked: false, message: null});
        }
      } catch (error) {
        if (!valid()) return;
        const corrupt = lease.blocked;
        lease.blocked = true; // Never overwrite a record that could not be read.
        ready = true;
        setState({scope, ready: true, blocked: corrupt, message: corrupt && error instanceof Error ? error.message : "Automatic recovery is unavailable. Stored progress has been preserved. You can still save explicitly."});
      }
    })();
    return () => {
      unsubscribe(); appState?.remove();
      // Capture the last frame even if layout cleanup already invalidated the
      // old session predicate. Identity validation prevents a new account/form
      // from being captured into the previous owner's record.
      if (ready && !lease.blocked) {
        try { lease.capture(props.baseline(), getValues()); } catch { /* Keep last valid snapshot. */ }
      }
      active = false;
      lease.release();
      if (writer.current === lease) writer.current = null;
    };
  }, [props.scope, attempt]);
  useEffect(() => {
    if (!state.notice) return;
    const timer = setTimeout(() => setState(current => ({...current, notice: undefined})), 6000);
    return () => clearTimeout(timer);
  }, [state.notice, props.scope]);
  const visible = state.scope === props.scope ? state : {scope: props.scope, ready: false, blocked: false, message: null, values: undefined, notice: undefined};
  return {writer, ...visible, notifyBlocked, markSettled, reportWarning};
}
