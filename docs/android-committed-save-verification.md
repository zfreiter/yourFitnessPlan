# Android committed-save integration verification

Use Node 22+ and a fresh disposable AVD named `WorkoutVerification-<name>`.
Keep it offline with airplane mode on and Wi-Fi disabled. Start a dedicated
loopback Metro session on a port above 8082 with both template sync flags off.
Map only that port using explicitly targeted ADB reverse, then connect only the
disposable debug app to that Metro session. A signed-in account is unnecessary
for committed-save verification. Obtain the exact JavaScript inspector ID from
that server's `/json/list`. The runner verifies the serial, AVD, network
isolation, reverse mapping, unique inspector target, and Android bundle origin.

```powershell
node scripts/verify-android-committed-save.cjs --device $serial --avd $avd --metro-port $port --target $inspectorId
```

This reuses `scripts/metro-development-runtime.cjs` and the separate-database,
cloned-module pattern from the existing Android deletion fixtures. It captures
current Metro factories without replacing live application modules. React, React
Hook Form, the test renderer, providers, and services have private instances.
Virtual host controls invoke the real creation/editing handlers inside Android
Hermes; persistence uses actual Android Expo SQLite. This is a programmatic
integration check, not a physical-tap or visual-layout test.

The harness creates a uniquely named `committed-save-verification-*.db`. Its
database module rejects any other database path. Synthetic fixtures use their
own profile, catalog exercise, workout, exercise, and set identities. No live
database or Supabase client is passed into the fixture. Remote sync entry points
throw rather than execute. The existing queue is never cleared or acknowledged.

## Exact checks

1. Mount the creation form with one exercise and set in a virtual React tree.
2. Arm one failure for its post-commit `getWorkoutById` call. The wrapper cannot
   inject before/during the transaction: it requires a completed native transaction,
   the expected persisted workout name/owner, and no active transaction. It
   consumes the arm before throwing.
3. Assert `success:true`, `data:null`, a separate `reloadError`, a disabled create
   button, and one simulated navigation. Invoke the old submit handler twice;
   assert only one create call and an unchanged fixture queue (three entries).
4. Invoke **Retry loading workouts**. Assert the restored workout/set values and
   byte-for-byte unchanged queue history.
5. Create a separate editing fixture and mount its real session provider. Add an
   exercise/set and change the workout name, then inject a separate post-commit
   hydration failure. Assert committed success, no persistence error, and the last
   valid context snapshot remaining visible.
6. Repeat save calls, including after another form edit. Assert no further write
   calls or queue changes (nine fixture entries remain at this point).
7. Invoke **Reload saved workout**. Assert both committed exercises return, the
   later unsaved name edit survives, and queue history remains unchanged.
8. Save that intentional later edit and repeat the old save callback. Assert exactly
   one additional update operation, no repeated child inserts, and two exercises.
9. Unmount the virtual trees, disarm injection, close/delete only the disposable
   database, and discard private module instances.

Expected Android logs include:

```text
[committed-save-verification] { operation: 'creation', phase: 'post-commit-read-failure', fixtureOnly: true }
[committed-save-verification] { check: 'creation-repeat-submission-blocked', passed: true }
[committed-save-verification] { operation: 'editing', phase: 'post-commit-read-failure', fixtureOnly: true }
[committed-save-verification] { check: 'editing-stale-baseline-writes-blocked', passed: true }
[committed-save-verification] { check: 'next-edit-does-not-repeat-committed-child-inserts', passed: true }
```

The host prints seven passing checks, four native commits (two initial creations
and two intentional edits), two consumed injections, zero remote attempts,
`injectionDisabled:true`, and `disposableDatabaseDeleted:true`. The runtime result
is `globalThis.__androidCommittedSaveVerification`.

## Disable, cleanup, and timeouts

Nothing is armed on startup, in production, or on the live service instance. The
injection exists only in a private fixture closure and is disarmed in `finally`.
Successful completion already disables it; no app restart is needed. The private
React scheduler shim is lexical and installs no global MessageChannel or act flag.

To retire the utility, remove the three new scripts, this document, and
`services/__tests__/androidCommittedSaveVerification.test.ts` together. Do not
remove the shared Metro runtime utility or any production save/hydration helpers.

A host timeout does not prove fixture completion or cleanup. Inspect the existing
runtime result before rerunning; `state:'running'` rejects another invocation. If
the runtime is unresponsive, do not blindly reload the app or delete database files.
Investigate the fixture first. It never needs recovery scripts or live queue edits.

## Recorded Android result

This historical run predates the explicit-target runner checks. The revised
runner has automated coverage and has not been rerun on Android.

The completed emulator run passed all seven checks. Before/after SHA-256 checks
of the live `workout.db`, `workout.db-wal`, and `workout.db-shm` matched, and the
disposable database was absent afterward. Live React's act queue was clear, no
global act flag remained, and no fixture React roots remained mounted.

Initial runner attempts failed during diagnostics, including Hermes source-string
handling and a shared React act/MessageChannel incompatibility. Those attempts
were inspected and cleaned up before the corrected, fully isolated run. The final
runner captures ASCII-safe factory source and uses private React/scheduler state.
