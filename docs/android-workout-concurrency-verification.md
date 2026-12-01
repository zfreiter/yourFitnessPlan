# Android atomic workout concurrency integration verification

This is an explicitly invoked development utility. It reuses the existing Metro inspector transport and private-factory/React renderer approach from the committed-save verification. It does not add an app screen, startup action, synchronization trigger, or recovery implementation. The production workout update, exclusive transaction, baseline comparison, ownership checks and sync queue implementation execute unchanged.

## Minimal emulator steps

Use the same fresh, offline disposable AVD and dedicated Metro setup described
in [committed-save verification](android-committed-save-verification.md).
Sign in interactively using a disposable test account on the fresh installation,
wait for startup to finish, then isolate the device before invoking this runner.
Supply that disposable account's UUID. The fixture checks the exact UUID against
the persisted local session before opening its synthetic database. Use Node 22+.

```powershell
node scripts/verify-android-workout-concurrency.cjs --device $serial --avd $avd --metro-port $port --target $inspectorId --owner $ownerId
```

No competing editor, navigation, app reload, rebuild, refresh, or manual fixture preparation is needed. The runner prints the complete report and exits successfully only if every scenario, counter and cleanup invariant passes. Expected output includes `state: "completed"`, seven passing checks, two typed conflicts, nine commits, four rollbacks, nine update service calls, one consumed reload-failure injection, zero remote attempts, and all four cleanup flags set to true.

For a timeout or uncertain result, inspect rather than starting a second run:

```powershell
node scripts/verify-android-workout-concurrency.cjs --device $serial --avd $avd --metro-port $port --target $inspectorId --owner $ownerId --status
```

The status command does not download factories, create data or start another test. It returns the existing report, including `running`, `failed`, or `completed`. A host timeout does not cancel Android work. A running report blocks another invocation. Do not restart the app or delete database files while it is running. If cleanup fails, the report names the unique fixture file and retains truthful cleanup flags; no broad deletion or live queue repair is attempted.

The runner requires a locally persisted, unexpired session with at least 30 seconds left. If it is unavailable, sign in normally and wait for initialization before running again. Verification reads the configured local auth storage of the already initialized client, without calling `getSession`, `getUser`, refresh or any network auth method. It does not print tokens. Account/token changes or active workout synchronization abort the fixture conservatively.

## Scenarios

1. **Parent conflict:** Create a disposable workout, read one committed baseline and derive two different name updates from that exact baseline. Commit the first. Submit the stale second. Observe the exact `WorkoutConflictError` thrown from the production transaction callback and rethrow it into native SQLite. Confirm the service returns the same error in `result.conflict`, the native transaction closes, the first name remains, and queue history is unchanged by rejection.
2. **Child-only conflict:** Repeat from a single baseline with set reps and weight only. Confirm the first set values persist, the parent name is unchanged, and the second operation adds no queue entry. This catches implementations that compare only the parent workout row.
3. **Workout ownership:** Use a second synthetic local owner and a separate disposable workout in the private database. Attempt to update/read it as the authenticated fixture principal. Confirm production ownership validation rejects the update and the read returns null.
4. **Child ownership:** Include a foreign fixture's set in an update to the authenticated fixture's workout, alongside an otherwise valid name edit. Confirm the production child ownership check rejects it and leaves all records unchanged.
5. **Account isolation:** Legitimately update the foreign owner's disposable workout, then save an independently retained baseline for the authenticated owner's separate workout. Both succeed without a false conflict or any cross-owner change.
6. **Committed reload barrier:** Mount the real private `WorkoutProvider`, React Hook Form and `WorkoutSessionProvider`. Inject one read failure only after the native transaction has completed and the committed fixture name/owner have been verified. Confirm committed success, a pending-reload barrier, repeated stale save callbacks and navigation-save attempts issuing no second update call, commit, or queue entry, even after a later form edit.
7. **Read-only reload:** Invoke the existing **Reload saved workout** handler. Confirm the committed snapshot is published, the later unsaved edit remains, and commits, service update calls and queue history do not change.

For every rejected operation, compare complete raw snapshots of `workouts`, `workout_exercises`, `exercise_sets`, `circuit_rounds`, `cardio_entries`, `cardio_intervals`, `sync_queue`, `sync_upload_lifecycle` and `app_meta`. Merely returning a conflict result is insufficient: the harness must observe the typed throw inside the production transaction callback, pass it through unchanged to native rollback, and receive that same error object back from the service result.

The scenarios intentionally submit the two independent edits sequentially from the same retained baseline. They verify native transaction-local stale-write detection and rollback deterministically, rather than introducing a timing race or depending on competing UI editors. They are not a simultaneous-writer lock stress test or a remote/RLS verification.

## Isolation and cleanup

Each run opens only `workout-concurrency-verification-<timestamp>-<random>.db` through Expo SQLite. Fixture workouts belong to the signed-in test account ID copied into a profile in that separate file. A second synthetic owner exists only inside that file; no second remote account is created. All workout/exercise/set IDs include the run token.

Cloned services receive a database module that rejects any path other than the unique fixture path. They do not receive the live application's database connection. Every private remote sync entry point throws, and loading a Supabase client through the private graph is forbidden. Queue rows are produced by the unchanged production transaction code and are never synchronized, cleared or acknowledged. No live database or real user workout is opened or modified by the fixture.

Instrumentation only counts calls, observes/rethrows transaction errors, and provides the one-shot post-commit read failure. It does not replace transaction behavior or ownership logic. React, React Hook Form, renderer and scheduler instances are private; the runner's MessageChannel and act-environment flag are lexical to private factories. Existing live module factories are not replaced. The harness finally disables injection, unmounts private React roots, closes the private database, checks its exact filename pattern, and deletes only that database. It reports individual cleanup failures instead of hiding them.

## Changed files

- `scripts/workout-concurrency-verification.cjs`: shared scenarios and integrity assertions.
- `scripts/android-workout-concurrency-fixture.cjs`: development/Android/account guards, private service graph, native SQLite fixture, typed-throw observation, real session reload-barrier verification and cleanup.
- `scripts/android-workout-concurrency-entry.js`: explicitly requested Metro graph and private renderer dependency.
- `scripts/verify-android-workout-concurrency.cjs`: existing Metro transport, ASCII-safe fresh factory capture, status mode and strict result validation.
- `scripts/android-committed-save-fixture.cjs`: fix the older fixture's update wrapper to forward all arguments, including the now-mandatory baseline. This is a verification-only compatibility defect; production updates are unchanged.
- `services/__tests__/androidWorkoutConcurrencyVerification.test.ts`: execute the same scenario driver against production SQL in Node SQLite; verify false-positive detection, queue-integrity assertions, account preflight, production/duplicate guards and status-only behavior.
- This document: execution steps, limits and recorded results.

The shared Metro transport and all archival utilities remain unchanged. No commit, push or merge is performed.

## Automated validation

- Full Jest run: 46 suites passed, 805 tests passed.
- TypeScript `--noEmit`: passed.
- `git diff --check`: passed.

```powershell
node --experimental-sqlite node_modules/jest/bin/jest.js --runInBand --watchAll=false --silent
node node_modules/typescript/bin/tsc --noEmit --pretty false
git diff --check
```

## Recorded Android execution

On 2026-11-16, the previous runner executed successfully against native Expo
SQLite and validated all seven checks. This historical run predates the
explicit-target checks. The revised runner has automated coverage and has not
been rerun on Android.

| Evidence | Actual result |
| --- | --- |
| Mode/state | `isolated-android-sqlite` / `completed` |
| Parent queue before/after rejected update | 4 / 4 |
| Child-only queue before/after rejected update | 8 / 8 |
| Typed transaction conflicts | 2 |
| Completed native transactions | 9 |
| Native transactions rejected/rolled back | 4 |
| Workout update service calls | 9 |
| Consumed post-commit failure injections | 1 |
| Private remote attempts | 0 |
| Cleanup | Trees unmounted, database closed/deleted, injection disabled |
| Live database access through fixture graph | `false` |
| Disposable filename | `workout-concurrency-verification-1794856333353-d12aa94681a0c.db` |

This is an actual Android execution result, distinct from Jest's Node SQLite coverage. Counters observe successful/rejected production exclusive transaction calls; the record does not claim a remote synchronization run or a live-database before/after checksum audit.

The read-only `--status` command subsequently returned the same completed report without rerunning the fixture. A separate ADB check (`adb shell run-as com.anonymous.yourFitnessPlan ls files/SQLite`) showed only `workout.db`, `workout.db-shm`, and `workout.db-wal`, confirming the disposable concurrency database was absent after cleanup.
