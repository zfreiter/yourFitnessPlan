# Verify Create Template draft recovery on Android

Use a development build on `feature/workout-session-polish` and two disposable accounts. Sign in and wait for startup to finish. Note the initial Workouts and Templates lists.

For a process termination check, confirm builder dialogs so their values are in the template form. Press Android Home, wait about a second for the background backup, and run `adb shell am force-stop <applicationId>` with the installed build's application ID. Relaunch the app and open **Templates → Create Template**. Cancel and Android Back exercise normal editor navigation. Backgrounding alone leaves the process running.

1. **Strength.** Enter distinct names and descriptions for the template and starting workout. Add a grouped pair with a supported tracking combination. Give one exercise a set and leave the other with zero sets. Force-stop, reopen, and choose **Restore Draft**. Verify all four text fields, type, exercise order, grouping, tracking, and set counts. Check that autosave added no entries to the Workouts or Templates lists.
2. **Cardio.** Add a Bike activity with two different work/rest intervals and enter distance and notes. Force-stop and restore. Verify interval order, durations, distance, and notes.
3. **Circuit.** Add two catalog exercises. Set rounds and rest and add a set to just one exercise. Force-stop and restore. Verify both exercises, their order, tracking combinations, round settings, and the empty set list.
4. **Restore and discard.** Verify the recovery prompt appears before the editor. Cancel the prompt and reopen to confirm the draft still exists. Choose **Discard Draft** and verify the form is blank. Separately, edit the form and use Cancel or Android Back. Choose **Continue Editing** and check the values, then choose **Discard Changes**. Force-stop and verify neither discarded form reappears.
5. **Save cleanup.** Restore a draft and tap **Save Template**. Verify the library shows exactly one new template. Force-stop and verify Create Template has no recovery offer. In a development SQLite inspector, check that the save created one template and one template outbox entry, with no workout rows or workout sync queue entries.
6. **Failed save.** Use the debugger or a test fixture to inject a transient SQLite write failure during Save Template. Confirm the editor retains the form and the library has no new template. Force-stop, restore the draft, remove the failure, and save again.
7. **Account isolation.** Back up a uniquely named draft for account A, then switch to account B. Verify B cannot see A's draft or name and can back up its own draft. Switch back to A and verify its draft is still available. Open **Create Workout** and **Edit Template** to confirm neither offers the Create Template draft.

An immediate foreground kill can lose the latest edit if Android delivers no background callback before the debounce finishes.
