# Stage 2: automatic local workout recovery

Implemented on `feature/workout-session-polish`. Unfinished edits are backed up to AsyncStorage; committed workouts, completion state, SQLite ownership/transaction checks, the sync queue and startup/manual-only Supabase synchronization remain under the existing explicit Save lifecycle. No recovery operation calls Supabase or saves a workout automatically.

## Storage and ordering

Each authenticated user/workout uses `workout-recovery:v1:<userId>:<workoutId>`. A draft contains version, state, identity, monotonically increasing revision, update timestamp, the expected committed baseline, complete form values and optional submitted-save metadata. All domain IDs, exercise/set order, grouping, circuit links/rounds, cardio and interval fields are retained. Submitted metadata includes its revision, complete snapshot, commit acknowledgment and, when available, the reloaded saved snapshot.

One writer owns a key inside the app's JS runtime. Duplicate mounted editors wait for the owner to release it rather than writing competing drafts. Accepted storage operations share a per-key queue across editor unmounts. In-flight SQLite saves hold the writer lease until their result is known. Old account/session callbacks cannot capture new data or display old review values in the new scope.

The installed RHF `subscribe({formState: {values: true}, callback})` API observes only the workout form. Synchronous operations are captured together in a microtask; the writer also coalesces pending snapshots. A failed old write cannot be retried over a newer accepted revision. A failed newest snapshot remains available for a background/foreground retry. Partial new group/circuit relationships are not stored; intentionally empty circuit metadata and unchanged legacy relationships can be retained. Temporary picker forms/state are independent of this subscription and are captured only when their Add operation updates the workout form.

Every meaningful edit schedules persistence promptly. Background/inactive events attempt another current-form capture and flush. Neither application termination events nor explicit Save are required to start a backup. There is necessarily a small interval between a form change and completion of the native storage operation.

## Restoration and conflicts

The editor's children are not mounted until recovery initialization is resolved. The supplied committed workout comes from the SQLite-backed workout context. If a draft exists, recovery rereads the complete current workout directly from SQLite before deciding whether to restore it. The canonical domain snapshot used by optimistic concurrency compares its baseline with the committed state.

Compatible unfinished values are restored with RHF reset, without changing their IDs or committing them. A six-second **Unsaved workout progress restored** notice appears. Hydration is rejected if the account/session, current form or supplied committed workout changed during the asynchronous read.

A conflicting draft remains untouched. The current committed workout is shown, the warning explains the conflict, and **Review stored progress** exposes a separate read-only summary. Saving is blocked until that preserved conflict is resolved by explicit Discard. Back uses the existing themed Save Changes / Continue Editing / Discard Changes dialog. There is no automatic merge, overwrite or retry.

Corrupt, unsupported-version and mismatched-identity records are preserved and are not fed into RHF. A deleted workout's record remains stored; a stale mounted editor that discovers its deletion shows an unavailable-workout message and keeps editing disabled. There is no age-based deletion. Drafts for deleted workouts do not recreate SQLite rows.

A storage read failure leaves existing bytes untouched, pauses automatic writes for that key, and permits explicit SQLite saving with a warning. A stalled storage read is bounded at two seconds. Individual backup attempts during Save are bounded at 750 ms; failed or stalled backups cannot indefinitely prevent an explicit SQLite save. Timed-out native operations are not canceled or run in parallel with newer accepted writes.

## Save and crash reconciliation

Save freezes the form and expected baseline, captures a submitted revision, and attempts to persist its submission metadata before calling the existing atomic update service. Storage failure does not suppress that SQLite operation. Failed SQLite saves and optimistic conflicts retain the form and its draft.

Confirmed commits are acknowledged locally. If the canonical saved snapshot is available, the record is cleared only when no newer meaningful edits remain; newer edits get a new draft against that saved baseline. If canonical reload fails after commit, the existing write barrier remains active and an acknowledged submission is retained. Read-only reload keeps newer form edits and updates recovery without another SQLite save.

On a later open, recovery recognizes a committed submission by comparing the complete current graph with the submitted snapshot, allowing only known production persistence normalizations such as trimming, optional descriptive arrays, ordering and scheduled-date formatting. If no newer values remain, it writes a cleared tombstone and opens the committed workout cleanly. If newer values remain, it restores them against the verified committed baseline. It never calls the update service to determine whether a save committed.

An unacknowledged submission whose original baseline still matches can be restored as unfinished work. An acknowledged commit whose current state cannot be reconciled, or an unexpected independently changed saved graph while newer edits exist, is retained for review instead of silently rebasing. Future persistence normalization changes may therefore produce a conservative conflict rather than automatic recovery. A failed metadata write followed by a crash may also require review; it cannot authorize overwriting an independently changed baseline.

## Durable Discard

Discard increments the writer generation and invalidates queued captures. It serializes a versioned cleared tombstone after any already-running write, waits for AsyncStorage to confirm it, then resets the form and lets the existing guard replay navigation. Old callbacks cannot write through the new generation. On failure, the form stays intact, navigation remains blocked and retry feedback appears. Continue Editing leaves recovery untouched. Tombstones are small retained records, not drafts to restore.

## Files changed in this stage

- `services/workoutRecovery.ts`: schema validation, comparison/reconciliation, per-key writer ownership, serialized/coalesced writes, acknowledgments, durable tombstones and bounded backup attempts.
- `hooks/useWorkoutRecovery.ts`: lifecycle/scope-safe hydration, RHF subscription, app-state flush, notices and conflict preservation.
- `context/WorkoutSessionContext.tsx`: explicit save/reload/discard integration and preserved navigation semantics.
- `features/workout-session/components/RecoveryReview.tsx`: read-only retained-progress review.
- `features/workout-session/components/activeWorkoutSession.tsx`: theme color for the recovery notice/review.
- `services/__tests__/workoutRecovery.test.ts`, `context/__tests__/workoutRecovery.test.tsx`, and `test-utils/workoutRecoveryFixture.ts`: storage/controller and React integration regressions.
- `services/__tests__/workoutRecoveryPersistence.test.ts`: crash reconciliation against actual production SQLite saves for all workout types, including inserted children and production normalization.
- `context/__tests__/workoutLeaveGuard.test.tsx`: Continue Editing retention and failed-durable-discard navigation coverage.
- Existing tests in `context/__tests__/workoutContext.test.tsx`, `context/__tests__/circuitSession.test.tsx`, and `features/create-workout/components/__tests__/{circuitMovement,strengthMovement,workoutSaveValidation}.test.tsx`: wait for asynchronous recovery readiness, model canonical save results, and close the first editor before reopening the same workout. Their existing behavioral assertions are retained.
- `package.json` and `jest.setup.js`: maintained AsyncStorage Jest adapter and per-test storage isolation, including suites that reset all mocks.
- `scripts/android-committed-save-fixture.cjs` and `scripts/android-workout-concurrency-fixture.cjs`: keep recovery AsyncStorage private/in-memory for the existing disposable SQLite fixtures; clone the new review component rather than loading live application UI.
- This document: behavior, limits, validation and Android procedure.

No production SQLite save/transaction/ownership/sync implementation, timer, archival utility, or synchronization trigger was changed. Nothing is committed, pushed or merged.

## Automated and native validation

Final automated result: **49 Jest suites passed, 852 tests passed**. TypeScript `--noEmit` passed and `git diff --check` passed.

Commands:

```powershell
node --experimental-sqlite node_modules/jest/bin/jest.js --runInBand --watchAll=false --silent
node node_modules/typescript/bin/tsc --noEmit --pretty false
git diff --check
```

Coverage includes strength/cardio/circuit/open form roundtrips; every nested field and stable ID; order and superset/compound/circuit relationships; restart and background flush; coalesced/overlapping/failed writes; stale-generation callbacks; multiple accounts/workouts and duplicate mounts; corrupt and unsupported records; deleted/independently changed workouts; stale hydration; temporary picker cancellation; successful/failed/conflicting saves; edits during saving; acknowledged and unacknowledged post-commit crash reconciliation; committed reload barriers; storage read/write failure and stalls; and durable discard/Stage 1 navigation behavior.

Historical native results are recorded in [Android concurrency verification](android-workout-concurrency-verification.md) and [Android committed-save verification](android-committed-save-verification.md). Follow those runbooks for the current explicit-target commands.

Concurrency: all seven checks passed, nine commits, four rollbacks, two typed conflicts, one reload-failure injection and zero remote attempts; the disposable database was deleted. Committed-save: all seven checks passed, four commits, two injections, zero remote attempts and the disposable database deleted. These harnesses intentionally keep recovery storage private in memory. They confirm the existing native save/transaction/barrier behavior with recovery enabled; they do **not** claim verification of native AsyncStorage across real process termination.

## Exact focused Android recovery procedure

Use a fresh disposable Android installation with its own Metro server and a disposable test account. Verify the AVD, serial and application ID, keep both template flags off, and take the installation offline after sign-in. Use new synthetic workouts, ideally one Strength workout with a superset or compound set, one Circuit workout with linked exercises, and one Cardio workout with intervals. Record their IDs if inspecting storage or SQLite.

1. **Baseline and no automatic commit:** Create and explicitly save each disposable workout. Reopen one and change its name, set values/type, ordering/grouping, circuit round/rest/notes, and cardio/interval fields as applicable. Do not press Save. Wait at least one second. Inspect SQLite and the fixture's sync queue if desired: its committed values/queue must remain at the explicit-save baseline.
2. **Real process termination:** Press emulator Home, then run:

   ```powershell
   adb -s $serial shell am force-stop $applicationId
   ```

   Launch the existing app again by tapping its launcher icon. Once startup finishes, open the same disposable workout. Expect the restored-progress notice and all unfinished values/IDs/order/groups intact. The workout remains uncommitted until Save. Repeat for the other workout types, and once force-stop directly after the one-second wait without pressing Home to demonstrate that termination callbacks are unnecessary.
3. **Picker cancellation:** Open an exercise/circuit/cardio picker, select temporary items without pressing its Add button, and cancel/back out. Force-stop/relaunch as above. Only changes previously accepted into the workout form should return; canceled selections must not appear.
4. **Continue and Discard:** Edit again, press Back and choose Continue Editing, then force-stop/relaunch. The draft must remain. Repeat Back and choose Discard Changes, wait for navigation to complete, force-stop/relaunch and reopen. The discarded changes must not return.
5. **Explicit Save:** Restore/edit a disposable draft and press Save. Reopen after force-stop. The committed values should be clean, with no duplicate exercises/sets or extra update from recovery. For deterministic native transaction conflicts and reload-barrier checks, run the two disposable verification commands above rather than attempting competing UI editors.
6. **Crash between commit and cleanup:** In React Native DevTools, set a breakpoint in `WorkoutSessionContext.saveWorkout` immediately after its awaited `workoutService.updateWorkout(...)` returns success, before the recovery acknowledgment/cleanup. Edit and Save a disposable workout. When stopped at that point, force-stop the app with the command above. Remove the breakpoint and relaunch. The saved graph must open cleanly without another update; a recognized already-committed submission is cleared locally. The submission's stable IDs must not be inserted again.
7. **Independent committed change:** Preserve a draft using force-stop, then use the existing production update service from a development fixture/debugger to explicitly commit a different value on that disposable workout with a freshly read baseline. Open it normally. Expect the current committed workout, a preserved-conflict warning and read-only Review stored progress. Save must not overwrite that newer baseline. Use Back/Discard only after reviewing the retained values.
8. **Account/workout isolation:** Leave separate drafts in two disposable workouts. Verify each restores its own values. Switch accounts normally; neither the draft form nor retained-review values from the previous account may appear. Return to the original account and verify its draft is still available.

For a one-shot **Discard cleanup failure**, after the draft has flushed, use DevTools to wrap the existing AsyncStorage instance's `setItem` only for that disposable recovery key and only when `JSON.parse(value).state === 'cleared'`. Have the wrapper restore the original method before returning `Promise.reject(new Error('Discard test failure'))`. Press Back/Discard: it must stay open with edits and retry feedback. The next Discard must succeed. Do not reject arbitrary keys or leave a global storage override installed.

Real process-termination recovery and these visual/manual flows remain device verification steps, not recorded passes in this document.

## Remaining limits

- No backup can protect the interval before its native write has completed, or a device/storage failure that prevents writes. Warnings retain explicit Save; durable Discard must wait for confirmed storage completion.
- Conflicts and unsupported records are retained rather than automatically merged or migrated. Review is read-only, with explicit Discard as the current resolution path. Deleted-workout drafts and tombstones are not automatically garbage-collected.
- Writer exclusion covers the normal single JS runtime. A separate concurrent React Native process would need a cross-process storage/lease protocol.
- Reconciliation uses the existing canonical hydrated domain model and known save normalizations. Ambiguous states are preserved for review. SQLite's transaction-level expected-baseline check remains the final protection on every explicit save.
