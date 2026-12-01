# Atomic workout optimistic concurrency

Implemented on `feature/workout-session-polish`. Inspection found ownership checks and exclusive transactions, but no expected-baseline comparison. Automatic local recovery remains unimplemented.

## Save contract

`workoutService.updateWorkout(userId, workoutId, changes, expectedBaseline)` requires the complete committed `Workout` used to produce the edits. Callers must retain that snapshot rather than fetching a new baseline immediately before submitting old edits.

The service snapshots both the baseline and changes before its first await. Inside the existing exclusive transaction it checks ownership, reads the complete current workout using that transaction's connection, and compares the baseline before any domain, lifecycle, deletion-evidence, or sync-queue writes. A mismatch throws `WorkoutConflictError` inside the transaction. The existing service result convention is preserved: callers receive `success: false`, a user-facing `error`, and the typed `conflict` with code `WORKOUT_CONFLICT`. There is no retry, rebase, merge, or overwrite fallback.

The comparison includes all domain fields represented in `Workout`: parent identity, owner, metadata and completion; exercise identity, library reference, descriptive fields, units, ordering and groups; set identity, parent, order, values and type flags; circuit identities, rounds, links, rest and notes; cardio identities, order, activity, mode, measurements, finisher and notes; and interval identities, parents, order, measurements and notes. Both row sequence and ordering columns are checked, including legacy ordering ties. Object property order and RHF-only properties are excluded. Missing optional SQL values compare as null; zero and empty strings remain distinct. Required child arrays cannot be omitted.

Successful writes and their ownership validation, normalization, deletion evidence, sync queue writes, and post-commit reload behavior are unchanged. A reload failure after commit still reports committed success and retains the existing session write barrier. A conflict leaves the form, its baseline, and navigation protection intact. Later edits are not reset, and a dirty session does not adopt a newly published committed workout.

## Caller audit and changed files

- `utils/workoutBaseline.ts`: deterministic domain snapshot and typed conflict error.
- `services/workoutService.ts`: transaction-local comparison; mandatory baselines for full updates and the older type, details, field, base-fields and completion helpers.
- `context/WorkoutSessionContext.tsx`: submits the retained committed baseline and preserves the typed conflict as its save error.
- `context/workoutContext.tsx`: legacy `saveWorkoutToDb` now requires a caller-supplied baseline, returns the typed service result, and no longer fetches a fresh baseline to apply potentially stale edits.
- `hooks/useDebouncedFieldUpdate.tsx`: currently has no consumers; requires and forwards an explicit baseline for its legacy field update.
- `services/devTransactionVerification.ts` and `services/devWorkoutSyncVerification.ts`: disposable verification callers now supply their fixture baseline. The ownership verification reuses its baseline across denied operations; it does not refresh after a conflict.
- `services/__tests__/circuitPersistence.test.ts`: real SQLite regression coverage and an exclusive transaction adapter that serializes contenders.
- `services/__tests__/cardioPersistence.test.ts`: supplies the committed baseline to the existing persistence regression.
- `context/__tests__/workoutContext.test.tsx`: adapts legacy context save calls to the mandatory baseline contract.
- `context/__tests__/workoutLeaveGuard.test.tsx`: conflict preserves unsaved edits, typed feedback and blocked navigation without reloading or retrying.
- This document records implementation, validation and device verification.

Production full-form saves use `WorkoutSessionContext`; the legacy context wrapper and the unused debounced hook were also audited. Lower-level child mutation APIs remain imperative operations rather than full-form saves; any such committed child change is detected by a subsequent full-form baseline comparison. Direct reorder APIs remain retired. No changes were made to remote synchronization timing, schema, archival utilities, timers, or scrolling fixes.

## Automated verification

At the initial implementation checkpoint, all 45 Jest suites passed (795 tests), along with TypeScript `--noEmit` and `git diff --check`. Later isolated Android SQLite verification passed the seven checks recorded in [Android concurrency verification](android-workout-concurrency-verification.md). The manual UI procedure below covers additional cases.

Run from the project root:

```powershell
node --experimental-sqlite node_modules/jest/bin/jest.js --runInBand --watchAll=false --silent
node node_modules/typescript/bin/tsc --noEmit --pretty false
git diff --check
```

Coverage includes successful saves for all workout types; competing saves from the same baseline; a child update between submission and transaction entry; changes to every editable parent, exercise, set, circuit, cardio and interval field; child insertion and deletion; missing or mismatched baselines; account isolation; frozen input snapshots; legacy update-helper conflicts; unchanged domain, lifecycle, metadata and queue rows after conflicts; existing injected queue rollback and committed/reload-failure regressions; and Stage 1 navigation behavior.

## Limits

This is local, content-based optimistic concurrency, not a remote revision protocol. Changes to server timestamps alone, or changes followed by an exact return to the same domain state, do not constitute a different domain baseline. It uses the existing hydrated domain representation, not raw SQL serialization. New persisted domain fields must be added to the snapshot when the model changes. Reads and comparison add work proportional to the workout's complete graph inside the exclusive transaction.

Desktop tests execute production SQL against Node SQLite with serialized exclusive transaction callbacks. Native Android lock behavior still needs device verification. SQLite lock/acquisition failures remain ordinary failed saves with edits retained; there is no automatic retry. Existing lower-level mutation APIs and sync replacement are not converted into remote or cross-operation compare-and-swap protocols by this change.

## Focused Android verification

Use a disposable workout containing grouped strength exercises and multiple set types, a circuit with linked exercises, and cardio intervals. A development fixture or debugger can retain a baseline and make a second service update; there is no new production debug UI.

1. Open the workout and make several edits. Save with no competing change. Confirm a successful reopen preserves ordering, groups, links, values and completion state.
2. Retain baseline A while editor A has unsaved changes. From another mounted editor or a development fixture, load baseline B and commit an independent update with `updateWorkout(userId, id, buildWorkoutChanges(B, editedB), B)`. Save editor A. Expect the changed-workout error, editor A's edits still visible, and the independent update intact in SQLite. Inspect the queue before and after A's failed save; no operations should be added by A.
3. Repeat using only a set value, group/order, circuit rest/round field, cardio measurement, and interval change in the competing update. Each must conflict even if A edited a different field.
4. Submit two updates concurrently from the same retained baseline. Expect at most one commit. The other must report a conflict, or an ordinary SQLite acquisition failure if native locking rejects acquisition; neither may overwrite the first. Do not add a retry to the fixture.
5. After a conflict press Back, then Continue Editing. Confirm edits remain. Try Save Changes from the leave dialog; it must stay on screen without replaying navigation or retrying automatically. Discard Changes should retain its existing Stage 1 behavior.
6. Inject a sync-queue failure in the existing disposable transaction verification fixture. Confirm rollback leaves both domain and queue rows unchanged. Inject a post-commit reload failure: confirm saved success, the reload barrier, and read-only reload without another save.
7. Change another workout or another account's workout and save the original with its unchanged baseline. Confirm no false cross-workout conflict. Attempt an update using a foreign owner/baseline; confirm rejection and unchanged records and queue.

Android steps are a manual procedure, not a claim that device verification has been performed. No commit, push or merge is part of this work.
