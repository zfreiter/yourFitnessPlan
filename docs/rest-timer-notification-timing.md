# Rest timer notification timing

The countdown uses `deadline = Date.now() + durationMs`, then displays
`ceil(max(0, deadline - Date.now()) / 1000)`. The native trigger is Expo SDK 54's
`{ type: DATE, date: new Date(deadline), channelId: "timer" }`. Installed
`expo-notifications` 0.32.17 serializes that Date to epoch milliseconds;
Android's `DateTrigger` passes that same timestamp to `AlarmManager.RTC_WAKEUP`.
Scheduling/permission delays do not extend the deadline. Neither relative
seconds nor seconds rounding are involved in native scheduling.

## Findings from the connected Android emulator

- The installed APK requested `POST_NOTIFICATIONS` but neither exact-alarm
  permission, despite both permissions already being declared in `app.config.ts`.
  The existing generated `android/app/src/main/AndroidManifest.xml` also lacked them.
- Five notification records with timestamped rest-timer IDs were delivered
  approximately 52.5 or 105 seconds after their IDs were created. Those timestamps
  are consistent with delayed 30/60-second inexact alarms, not an epoch-unit error.
- SDK 54's installed Android code uses `setExactAndAllowWhileIdle` only when
  exact alarms are allowed; otherwise it uses `setAndAllowWhileIdle`.
- Host and emulator epoch seconds matched within the one-second resolution of
  the read-only comparison. This does not establish what happened during the
  earlier runs or prove that a previously displayed countdown was current.

An old completed rest's delayed native alarm could previously remain scheduled
while a subsequent rest counted down. This is a confirmed lifecycle gap and a
plausible explanation for an apparently early alert during the subsequent rest;
the exact 11-seconds-remaining observation has not been reproduced.

The fix cancels such obsolete alarms on a subsequent start, recognizes legacy
orphan alarms even without their deleted storage key, and suppresses obsolete
timer alerts in the foreground handler. Matching foreground delivery refreshes
the displayed countdown against the deadline. Natural completion without a
replacement still preserves its native notification. Unrelated notifications
are not canceled or filtered.

## Native rebuild is required

Restarting Expo/Metro does not update Android permissions. The local generated
manifest has been aligned with the existing Expo config. For another generated
native tree, synchronize configuration without deleting application data:

```powershell
npx expo prebuild --platform android --no-install
npm run android
adb shell dumpsys package com.anonymous.yourFitnessPlan
adb shell cmd appops get com.anonymous.yourFitnessPlan SCHEDULE_EXACT_ALARM
```

Verify that the installed manifest declares the configured exact-alarm
permissions and that exact alarm access is available. If Android exposes an
Alarms & reminders setting for this build, verify it is allowed. No dependency
upgrade is needed. Do not uninstall the app or clear storage to apply this fix.

During this investigation, `:app:assembleDebug` succeeded and the APK was
installed with `adb install -r`. The installed package then reported both
`SCHEDULE_EXACT_ALARM` and `USE_EXACT_ALARM` granted.

## Verified on Android API 35

A fresh, offline AVD with the app signed out had notification permission and
exact-alarm access. Android's `notification_enqueue` and `notification_alert`
events were matched to each timer's unique tag.

| Scenario | Native posts | Native alert events |
| --- | ---: | --- |
| Foreground, 7 seconds | 1 | 1, 251 ms after the deadline |
| Background, 10 seconds | 1 | 1, 234 ms after the deadline |
| Stop, 8 seconds | 0 | 0 through more than 4 seconds past the deadline |
| Immediate replacement, 12 seconds then 6 seconds | 1 for the replacement | 1 for the replacement, 231 ms after its deadline. The original produced no events through 4 seconds past its deadline. |

These checks verified Android alert events. Audible playback was not tested on
the headless emulator.

## Device verification

1. Enable Timer Alerts notifications and sound, and confirm exact-alarm access.
2. Run one 30-second rest, then one 60-second rest, each to completion in the
   foreground. Each should produce one native alert at zero.
3. Repeat while backgrounded and with repeated foreground/background changes.
   Activation must not schedule a second alarm.
4. Start 30 seconds, Stop after five seconds, and wait past the deadline. Repeat
   with immediate Stop and rapid Start/Stop/Start. Only the uncanceled replacement
   may alert.
5. Complete a rest and immediately start another. The previous rest must not
   produce a delayed alert during the replacement.
6. Navigate away/back or reload during an active rest; verify the original
   deadline. Reload after cancellation; verify no restored countdown or alert.

Development logs prefixed `[rest-timer]` include start/deadline, schedule
acknowledgment, skipped scheduling, cancellation, and foreground receipt with
native trigger/remaining time. Compare IDs to distinguish current delivery from
a stale run. A scheduling acknowledgment alone does not prove actual delivery.

Android may still delay alarms under system restrictions. Native cancellation
failures retain ownership for retry; an already delivered alert cannot be
retracted by canceling its schedule.
