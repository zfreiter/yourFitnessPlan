# Stage 3A: Template library

The authenticated main tab navigator now includes **Templates**. The library lists active templates for the session's owner, refreshes on focus or explicit local Refresh, and refreshes immediately after service mutations. No synchronization or remote requests are scheduled. There is no Create Workout integration, creation screen, editing screen or Save as Template action.

Cards show the library name, workout type and exercise/set/cardio/circuit counts. A read-only scrollable preview shows the starting workout name, descriptions, every exercise and set value, warm-up/max flags, superset/compound/circuit membership, circuit repeat/rest/notes, and all cardio entries and intervals. Mixed payloads are displayed completely regardless of their primary type. Missing catalog references retain their descriptive snapshots. Existing ambiguous set unit semantics are preserved rather than converted or relabelled; cardio fields use the existing editor's min/km/seconds labels.

Duplicate uses the Stage 2 service's default “(copy)” name and new independent template identity. Delete requires a themed confirmation; Android Back and Cancel dismiss without deleting. Actions are locked during a mutation. Both pass the displayed expected revision. Conflicts refresh the local list, explain that the user must review it, and do not retry the mutation. A confirmed commit followed by a list failure reports success and the separate load error, avoiding a misleading failed-save retry.

The account subtree is keyed by owner and auth session key, never the navigator. Previous rows/dialogs disappear on an account/session change. Focus generations and request tickets prevent old reads or mutation completions from updating the visible screen. Already submitted local transactions may complete for their original owner; they cannot be applied to the newly visible account. A mutation completing across blur/refocus triggers another local read without repeating the mutation.

Stage 2's strict `list` fails the whole read if any active row is invalid or unsupported. The library shows a preserved-data error and Retry via Refresh, with no actions available on invalid content; it deliberately does not bypass validation or silently omit bad rows. Per-row quarantine/repair is outside Stage 3A and would need a separately reviewed service API.

## Android verification

Use the existing Android **development emulator with a disposable test account**, not a production device/account. Start its normal Metro server on port 8081 and open **Templates** once so the production service is initialized. No manual SQL, recovery changes, competing editors or remote changes are required.

1. Confirm the empty state (if the test account has no templates). Test Android Back/tab history. Confirm the Templates tab appears only inside authenticated navigation.
2. Replace `TEST_ACCOUNT_UUID` below with that signed-in disposable account's UUID. From the repository root:

   ```powershell
   adb devices
   node scripts/template-library-fixtures.cjs --seed TEST_ACCOUNT_UUID
   ```

   Require `state: completed` with three row IDs. This development-only helper uses the loaded Stage 2 `workoutTemplateService.create` to add new disposable strength, cardio and circuit templates in the emulator's local database. It verifies the explicit owner against the cached unexpired session before each operation. It does not touch any existing workouts/templates, use SQL, call remote APIs, or trigger synchronization. Normal dedicated template outbox entries are expected. The service supplies all template IDs. Avoid reloading the JS runtime until cleanup: the disposable-ID manifest is kept in memory. If the host times out, inspect `node scripts/template-library-fixtures.cjs --status` before retrying.
3. Tap **Refresh templates** or leave and return to the tab. Check card summaries. Preview all three types and scroll to every section; verify supersets, circuits and intervals. Android Back closes the preview before leaving the tab. Check light/dark mode, large text and TalkBack labels/focus.
4. Duplicate a fixture. Its copy appears immediately with “(copy)” in its name. Delete the original: first cancel/Back and verify it remains, then confirm and verify immediate removal. The duplicate must remain. Delete all manually created copies through the library when finished.
5. Open a preview/confirmation, switch/sign out and into another test account, and confirm no prior rows or dialogs remain. Return to the original test account to finish cleanup. Same-account sign-out/sign-in must also reload rather than retain a dialog.
6. Without restarting the runtime, clean up surviving seeded originals through the same revision-protected service:

   ```powershell
   node scripts/template-library-fixtures.cjs --cleanup TEST_ACCOUNT_UUID
   ```

   Only recorded fixture IDs are considered. Already UI-deleted originals are skipped. A changed revision causes a safe failure instead of overwriting newer data. Deletion retains normal local tombstones/outbox history; it does not hard-delete storage or reset the database. Copies made in the UI are intentionally outside the helper's manifest and must be deleted in the UI. If the runtime restarted and lost the manifest, use the clearly named `Disposable UI <timestamp> ...` cards to delete the test templates manually.

The Node/React regressions cover loading/empty/error/unsupported states, detailed previews, duplication/deletion/revision conflicts, pending actions, confirmed commits with failed refresh, accounts/sessions, out-of-order reads, stale mutation completions and light/dark tokens. Helper tests validate all three seeded payloads and guard production/account/cleanup boundaries. Android visual and accessibility checks remain manual; automated test success alone is not an Android UI pass.

Stage 3A automated results: **55 suites, 1,037 tests passed**, including 22 library UI tests and eight fixture-helper tests. TypeScript `--noEmit` and `git diff --check` passed. Android library interaction/visual verification has not been executed in this stage.
