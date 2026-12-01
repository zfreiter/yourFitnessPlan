# Verify Create Workout draft recovery on Android

The automated Create Workout regressions cover draft restore, discard, save retry, and account changes with mocked storage. The steps below are a device runbook. They do not record a pass for the complete native matrix.

Use a development build on a disposable Android installation and two disposable accounts. Verify the AVD identity and installed application ID, and note the initial Workouts list. Keep template sync disabled. After startup settles, run the recovery checks offline once the account is signed in.

## Process termination

For each recovery check, confirm any picker or builder dialogs so their values are in the main form. Press Android Home to background the app, wait about a second for the local backup, then run `adb -s <disposable-serial> shell am force-stop <applicationId>` with the verified serial and installed application ID. Relaunch from the launcher, sign back into the same account if prompted, and open **Create Workout**. Android Back, swiping a route away, and backgrounding alone are separate navigation or lifecycle checks.

1. **Strength.** Enter a name, description, and a date and time. Add a grouped pair with a populated set on one exercise and zero sets on the other. After process termination, verify that **Restore Draft** and **Discard Draft** appear before the editor. Restore. Verify metadata, tracking combinations, exercise order, group membership, and the empty set list. Check that the Workouts list still matches the baseline.
2. **Cardio.** Create a draft with an interval activity, duration, distance, and two different work/rest intervals. Terminate and restore. Verify activity, measurements, interval order, and notes.
3. **Circuit.** Create a draft with two exercises, rounds, and rest. Give only one exercise a set. Terminate and restore. Verify the same round settings, exercise order, and set counts.
4. **Discard.** At the recovery prompt, tap **Discard Draft**, terminate again, and verify that the next form is blank. Separately, edit a fresh form, hide the keyboard, and press Android Back. Verify **Continue Editing** preserves the form. Press Back again, choose **Discard Changes**, then reopen and confirm that no recovery prompt reappears.
5. **Save cleanup.** Restore a draft and tap **Create workout**. Verify exactly one workout appears. Terminate and reopen Create Workout and confirm the saved draft is absent. With a debug-injected SQLite save failure, repeat and confirm the draft remains recoverable until a successful retry.
6. **Account isolation.** Back up a uniquely named draft for account A by backgrounding or leaving the screen covered, then terminate the process. Switch to account B and open Create Workout. Verify A's draft and name are absent. Sign back in as A and verify its draft remains available. Check that draft writes did not create workout rows, workout queue entries, or send a sync request.

The most recent edit can be lost if Android kills a foreground process before its debounce finishes and delivers no background callback. Backgrounding before force-stop exercises the supported lifecycle flush.
