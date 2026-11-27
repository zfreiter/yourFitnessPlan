# Stage 3B · Use Template in Create Workout

Create Workout offers **Use Template** and the existing workout type picker for starting from scratch. The picker lists active templates for the signed-in account and previews their starting values. Applying re-reads the selected revision and checks local catalog references before updating the form. The current workout ID and scheduled date and time are retained. Nonblank details, nondefault effort or completion, and existing exercise, cardio or circuit rows require replacement confirmation. Choosing a workout type or scheduled date alone does not require confirmation.

The copied values live in the Create Workout form until the user taps **Create workout**. The existing atomic workout insert handles that explicit save. The source template and its history remain independent of the new workout.

## Stage 3D recovery follow-up

An applied template is an unsaved in-memory Create Workout draft. Leaving or losing the screen can discard it under the existing Create Workout navigation behavior. Stage 3D must cover navigation away and recovery for both scratch and template-based drafts, including edits made after applying a template. Keep creation-draft handling independent of saved-workout recovery.

## Android verification checklist

Use an Android development emulator with a signed-in disposable account and at least two locally available strength exercises with rep tracking. Run Metro on port 8081. Open **Templates** and **Create Workout** once before seeding. Use the disposable account's UUID in the commands below.

Use `--seed-create-workout` for this checklist. The Stage 3A `--seed` strength and circuit fixtures deliberately store null catalog IDs for preview testing. Existing fixtures keep their original references and names. If a Stage 3A fixture manifest is still active, run `--status` and use `--cleanup` for its original account before seeding the new batch.

```powershell
adb devices
node scripts/template-library-fixtures.cjs --seed-create-workout TEST_ACCOUNT_UUID
```

Check for `state: completed` and four fixture IDs. In the picker, select the new **Disposable UI … Create Workout** fixtures. The strength and circuit fixtures use real local catalog IDs, and the cardio fixture has an interval and needs no exercise catalog IDs. The **Create Workout missing catalog** fixture intentionally has unresolved IDs for the error check.

- Open Create Workout from a scheduled day. Verify the scratch path still works by choosing a workout type and editing a field. Open **Use Template**, preview each fixture, and use Android Back from preview and the list. Confirm the draft is unchanged.
- Change the date and time and enter a name or add an exercise. Preview a template and tap **Apply template**. Cancel the replacement, verify the draft is unchanged, then confirm replacement. Check that the type picker and visible editor agree and the selected date and time are retained.
- Apply the strength fixture. Check both groups and their set values. Edit reps, add and remove a set, move a group, and add and remove an exercise. Apply the circuit fixture in another draft and move the circuits, edit a set value, and verify the round relationships. Apply the cardio fixture and edit an interval's work or rest duration.
- Preview and apply the **missing catalog** fixture. Verify the error leaves the form unchanged. On a test account with an existing malformed or unsupported saved template, verify the picker shows a generic warning and other templates remain usable.
- Verify that previewing, applying, and abandoning a draft creates no workout. Apply a template again, edit its name and a value, and tap **Create workout**. Reopen the new workout and verify the saved values, then delete it. Reopen the source template and verify its content still matches the original preview.
- Open the picker with one test account, then switch accounts or sign out and back in. Verify the old preview disappears and the new session only shows its own templates. Check Android Back, TalkBack, large text, and dark mode.

Return to the original account before cleaning up the recorded fixtures. Keep Metro and the app runtime running until cleanup.

```powershell
node scripts/template-library-fixtures.cjs --cleanup TEST_ACCOUNT_UUID
```

If a fixture command times out, inspect `node scripts/template-library-fixtures.cjs --status` before retrying. If the runtime restarted and lost the manifest, delete the named disposable templates through the library.
