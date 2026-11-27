import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import { useWorkoutRecovery } from "@/hooks/useWorkoutRecovery";
import { cloneWorkout, matchesRecoveryCommit, attemptRecoveryPersistence, type RecoverySubmission } from "@/services/workoutRecovery";
import { RecoveryReview } from "@/features/workout-session/components/RecoveryReview";
import { assertNoEmptyCircuits } from "@/utils/circuitValidation";
import { useWorkout } from "./workoutContext";
import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { useFormContext, useWatch } from "react-hook-form";

import { Workout } from "@/types/interfaces/types";
import { useAuth } from "@/context/authContext";
import { workoutService } from "@/services/workoutService";
import { Pressable, Text, View } from "react-native";
import {
  buildWorkoutChanges,
  hasWorkoutChanges,
} from "@/utils/workoutChangeUtils";

export interface WorkoutSessionContextType {
  saveWorkout: () => Promise<{ success: boolean }>;
  isSaving: boolean;
  isUpdateNeeded: boolean;
  saveError: Error | null;
  hasUnsavedChanges: boolean;
  canLeave: () => boolean;
  saveForNavigation: () => Promise<boolean>;
  discardChanges: () => Promise<boolean>;
}

export const WorkoutSessionContext = createContext<
  WorkoutSessionContextType | undefined
>(undefined);

export function useWorkoutSession(): WorkoutSessionContextType {
  const context = useContext(WorkoutSessionContext);

  if (!context) {
    throw new Error(
      "useWorkoutSession must be wrapped in a WorkoutSessionProvider",
    );
  }

  return context;
}

interface WorkoutSessionProviderProps {
  children: ReactNode;
  workout: Workout;
  textColor?: string;
}

export const WorkoutSessionProvider = ({
  children,
  workout,
  textColor,
}: WorkoutSessionProviderProps) => {
  const { control, getValues, reset, subscribe } = useFormContext<Workout>();
  const { user, sessionKey } = useAuth();
  const isCurrent = useSessionLifetime();
  const scope = useMemo(() => ({}), [user?.id, sessionKey, workout.id]);
  const activeScope = useRef<object | null>(scope);
  activeScope.current = scope;
  useLayoutEffect(() => {
    activeScope.current = scope;
    return () => { if (activeScope.current === scope) activeScope.current = null; };
  }, [scope]);
  const isOwned = useCallback(() => isCurrent() && activeScope.current === scope && !!user?.id
    && getValues("id") === workout.id && getValues("user_id") === user.id,
  [isCurrent, scope, getValues, workout.id, user?.id]);
  const { insertWorkout, reportCommittedReloadFailure, pendingCommittedWorkouts } = useWorkout();

  const [baseline, setBaseline] = useState<Workout>(workout);
  const baselineRef = useRef(workout);
  const saving = useRef(false);
  const requiresReload = pendingCommittedWorkouts?.[workout.id];
  const pendingReload = useRef<{ submitted: Workout } | null>(requiresReload ? { submitted: requiresReload } : null);
  const [reloadError, setReloadError] = useState<string | null>(requiresReload ? "Workout saved. Reload before saving further edits." : null);
  const appliedWorkout = useRef(workout);
  const adoptRecoveryBaseline = useCallback((value: Workout) => {
    baselineRef.current = value; setBaseline(value); pendingReload.current = null; setReloadError(null);
  }, []);
  const recovery = useWorkoutRecovery({scope, userId: user?.id, workout, isOwned, getValues, reset, subscribe,
    baseline: () => baselineRef.current, adoptBaseline: adoptRecoveryBaseline});
  const recoveryStatus = useRef({ready: recovery.ready, blocked: recovery.blocked});
  recoveryStatus.current = {ready: recovery.ready, blocked: recovery.blocked};

  // Watch the entire form
  const currentWorkout = useWatch({
    control,
  }) as Workout;

  const changes = useMemo(
    () => buildWorkoutChanges(baseline, currentWorkout),
    [baseline, currentWorkout],
  );

  const isUpdateNeeded = recovery.ready && !recovery.blocked && !reloadError && hasWorkoutChanges(changes);
  const hasUnsavedChanges = isOwned() && (recovery.blocked || hasWorkoutChanges(
    buildWorkoutChanges(pendingReload.current?.submitted ?? baseline, currentWorkout),
  ));
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<Error | null>(null);

  useEffect(() => {
    setIsSaving(false);
    setSaveError(null);
    saving.current = false;
    pendingReload.current = requiresReload ? { submitted: requiresReload } : null;
    if (requiresReload) reset(requiresReload);
    setReloadError(requiresReload ? "Workout saved. Reload before saving further edits." : null);
  }, [sessionKey, user?.id, workout.id]);

  const adoptSavedWorkout = useCallback((saved: Workout, submitted: Workout) => {
    const editedDuringSave = hasWorkoutChanges(buildWorkoutChanges(submitted, getValues()));
    baselineRef.current = saved;
    setBaseline(saved);
    reset(saved, editedDuringSave ? { keepValues: true } : undefined);
    pendingReload.current = null;
    setReloadError(null);
  }, [getValues, reset]);

  const retryReload = useCallback(async () => {
    const pending = pendingReload.current;
    if (!isOwned() || saving.current || !pending || pending.submitted.user_id !== user?.id) return;
    saving.current = true;
    setIsSaving(true);
    try {
      const saved = await workoutService.getWorkoutById(user.id, pending.submitted.id);
      if (!isOwned() || pendingReload.current !== pending) return;
      if (!saved) throw new Error("Committed workout unavailable");
      if (hasWorkoutChanges(buildWorkoutChanges(pending.submitted, getValues())) && !matchesRecoveryCommit(baselineRef.current, pending.submitted, saved)) {
        recovery.notifyBlocked("The saved workout changed. Newer local progress has been preserved for review.", cloneWorkout(getValues()));
        return;
      }
      adoptSavedWorkout(saved, pending.submitted);
      insertWorkout(saved);
      try { await attemptRecoveryPersistence(recovery.writer.current?.settled(saved, getValues()) ?? Promise.resolve()); }
      catch { if (isOwned()) recovery.reportWarning("Workout saved. Local recovery cleanup failed; your saved workout is safe."); }
    } catch {
      // Keep the write barrier until a complete, current snapshot is available.
      if (isOwned()) setReloadError("Workout saved. Reload failed. Reload before saving further edits.");
    } finally {
      if (isOwned()) { saving.current = false; setIsSaving(false); }
    }
  }, [adoptSavedWorkout, insertWorkout, isOwned, user?.id, getValues, recovery.writer, recovery.reportWarning]);

  const saveWorkout = useCallback(async () => {
    if (!isOwned()) return { success: false };
    if (!recoveryStatus.current.ready || recoveryStatus.current.blocked) {
      setSaveError(new Error("Review or discard the preserved workout progress before saving."));
      return { success: false };
    }
    if (saving.current) return { success: false };
    if (pendingReload.current) return { success: true };
    const currentWorkout = JSON.parse(JSON.stringify(getValues())) as Workout;
    const expectedBaseline = cloneWorkout(baselineRef.current);

    const changes = buildWorkoutChanges(baselineRef.current, currentWorkout);

    if (!hasWorkoutChanges(changes)) {
      return { success: true };
    }

    saving.current = true;
    setIsSaving(true);
    setSaveError(null);
    const writer = recovery.writer.current;
    const releaseHold = writer?.hold();
    let submission: RecoverySubmission = {revision: writer?.revision ?? 0, values: currentWorkout, committed: false};

    try {
      assertNoEmptyCircuits(currentWorkout.exercises, currentWorkout.circuit_rounds);
      if (!user?.id || currentWorkout.user_id !== user.id) {
        throw new Error("Workout does not belong to the authenticated user");
      }
      try {
        if (writer) {
          const pending = writer.submit(expectedBaseline, currentWorkout);
          submission = writer.record?.submission ?? submission;
          await attemptRecoveryPersistence(pending);
        }
      }
      catch { if (isOwned()) recovery.reportWarning("Automatic backup is unavailable. Explicit saving will still be attempted."); }
      if (!isOwned()) return { success: false };
      const result = await workoutService.updateWorkout(
        user.id,
        currentWorkout.id,
        changes,
        expectedBaseline,
      );

      if (!isOwned()) return { success: false };
      if (!result.success) {
        throw result.conflict ?? new Error(result.error ?? "Failed to update workout");
      }

      /*
       * Use the freshly loaded workout as the new source
       * of truth if the service returns it.
       */
      let savedWorkout = result.data;
      // Compatibility for callers returning committed success without a snapshot.
      // A declared reload failure is never retried automatically here.
      if (!savedWorkout && !result.reloadError) {
        try { savedWorkout = await workoutService.getWorkoutById(user.id, currentWorkout.id); } catch { /* Saved; reload remains pending. */ }
      }
      if (!isOwned()) return { success: false };
      try { await attemptRecoveryPersistence(writer?.acknowledged(submission, savedWorkout ?? null, expectedBaseline, getValues()) ?? Promise.resolve()); }
      catch { if (isOwned()) recovery.reportWarning("Workout saved. Local recovery could not be updated; saved data is safe."); }
      if (!isOwned()) return { success: false };
      if (savedWorkout) {
        if (hasWorkoutChanges(buildWorkoutChanges(currentWorkout, getValues())) && !matchesRecoveryCommit(expectedBaseline, currentWorkout, savedWorkout)) {
          recovery.notifyBlocked("Workout saved, but newer local edits need review because the saved version changed. Your progress has been preserved.", cloneWorkout(getValues()));
          return { success: true };
        }
        adoptSavedWorkout(savedWorkout, currentWorkout);
        insertWorkout(savedWorkout);
        try { await attemptRecoveryPersistence(writer?.settled(savedWorkout, getValues()) ?? Promise.resolve()); }
        catch { if (isOwned()) recovery.reportWarning("Workout saved. Local recovery cleanup failed; saved data is safe."); }
      } else {
        pendingReload.current = { submitted: currentWorkout };
        setReloadError("Workout saved. Reload failed. Reload before saving further edits.");
        reportCommittedReloadFailure?.(currentWorkout);
      }

      return { success: true };
    } catch (error) {
      const normalizedError =
        error instanceof Error ? error : new Error("Failed to update workout");

      if (isOwned()) setSaveError(normalizedError);

      return { success: false };
    } finally {
      releaseHold?.();
      if (isOwned()) { saving.current = false; setIsSaving(false); }
    }
  }, [getValues, user?.id, insertWorkout, isOwned, adoptSavedWorkout, reportCommittedReloadFailure,
    recovery.ready, recovery.blocked, recovery.writer, recovery.reportWarning, recovery.notifyBlocked]);

  const canLeave = useCallback(() => isOwned() && recoveryStatus.current.ready && !recoveryStatus.current.blocked && !saving.current && !hasWorkoutChanges(
    buildWorkoutChanges(pendingReload.current?.submitted ?? baselineRef.current, getValues()),
  ), [isOwned, getValues, recovery.ready, recovery.blocked]);

  const saveForNavigation = useCallback(async () => {
    if (!isOwned() || saving.current) return false;
    if (canLeave()) return true;
    if (pendingReload.current) {
      setSaveError(new Error("Reload the saved workout before saving newer changes."));
      return false; // The existing write barrier is not another successful save.
    }
    const result = await saveWorkout();
    return result.success && isOwned() && canLeave();
  }, [isOwned, canLeave, saveWorkout]);

  const discardChanges = useCallback(async () => {
    if (!isOwned() || saving.current) return false;
    const writer = recovery.writer.current;
    if (!writer || !recovery.ready) return false;
    // A durable discard and a workout write must never overlap.
    saving.current = true;
    setIsSaving(true);
    const releaseHold = writer.hold();
    try {
      await writer.discard();
      if (!isOwned()) return false;
      // A committed/reload-pending snapshot remains committed, not discarded.
      reset(pendingReload.current?.submitted ?? baselineRef.current);
      writer.resume();
      recoveryStatus.current.blocked = false;
      recovery.markSettled();
      setSaveError(null);
      return isOwned();
    } catch {
      if (isOwned()) setSaveError(new Error("Unable to discard stored workout progress. Stay here and try Discard Changes again."));
      return false;
    } finally {
      releaseHold();
      if (isOwned()) { saving.current = false; setIsSaving(false); }
    }
  }, [isOwned, reset, recovery.writer, recovery.ready, recovery.markSettled]);

  useEffect(() => {
    // Adopt committed external changes only while the session has no unsaved edits.
    if (appliedWorkout.current === workout) return;
    if (!recovery.ready || recovery.blocked || saving.current) return;
    if (pendingReload.current && workout.id === pendingReload.current.submitted.id) {
      appliedWorkout.current = workout;
      adoptSavedWorkout(workout, pendingReload.current.submitted);
      return;
    }
    if (workout.id === baseline.id && isUpdateNeeded) return;
    appliedWorkout.current = workout;
    if (workout.id !== baseline.id || hasWorkoutChanges(buildWorkoutChanges(baseline, workout))) {
      setBaseline(workout);
      baselineRef.current = workout;
      reset(workout);
    }
  }, [workout, baseline, isUpdateNeeded, reset, adoptSavedWorkout, recovery.ready, recovery.blocked]);

  const contextValue = useMemo<WorkoutSessionContextType>(
    () => ({
      saveWorkout,
      isSaving,
      isUpdateNeeded,
      saveError,
      hasUnsavedChanges,
      canLeave,
      saveForNavigation,
      discardChanges,
    }),
    [saveWorkout, isSaving, isUpdateNeeded, saveError, hasUnsavedChanges, canLeave, saveForNavigation, discardChanges],
  );

  return (
    <WorkoutSessionContext.Provider value={contextValue}>
      {recovery.notice && <Text style={{color: textColor}} accessibilityLiveRegion="polite">{recovery.notice}</Text>}
      {recovery.message && <Text style={{color: textColor}} accessibilityRole="alert">{recovery.message}</Text>}
      {recovery.values && <RecoveryReview workout={recovery.values} color={textColor} />}
      {!recovery.ready && !recovery.message && <Text style={{color: textColor}}>Checking for unfinished workout progress...</Text>}
      {reloadError && <View>
        <Text accessibilityRole="alert">{reloadError}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Reload saved workout" disabled={isSaving}
          onPress={retryReload} style={{ minHeight: 44, padding: 12, justifyContent: "center" }}>
          <Text>Reload saved workout</Text>
        </Pressable>
      </View>}
      {recovery.ready && children}
    </WorkoutSessionContext.Provider>
  );
};
