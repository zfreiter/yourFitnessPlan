# Stage 4D.1 native SQLite migration verification

## Historical sources

Git commit hashes are unavailable. The following dated Codex tool outputs captured the actual file before the v3 edit. Paths are relative to the local Codex sessions directory. Line numbers refer to transcript records. Only the relevant source was extracted. TypeScript annotations and export syntax were adapted for CommonJS.

| Fixture | Source capture (UTC) |
|---|---|
| v1 | `2026/11/21/rollout-2026-11-21T22-35-28-01a201f7-8652-76e3-b2cc-c4360ad31366.jsonl:1059`, 2026-11-23 06:15:14.959. Corroborated by `2026/11/16/rollout-2026-11-16T09-58-44-01a1e582-eb58-7750-87ea-d9b1788d402c.jsonl:988`, 2026-11-18 17:49:59.116. |
| v2 | `2026/11/21/rollout-2026-11-21T22-35-28-01a201f7-8652-76e3-b2cc-c4360ad31366.jsonl:1770`, 2026-11-23 08:26:47.756. Corroborated by the post-edit capture at line 1186 in the same transcript, 2026-11-23 06:46:35.188. |

The `app_meta` and `profiles` tables in the scenario are minimal fixture prerequisites. All seeded records are synthetic. The Strength payload comes from the checked-in Stage 4B mapper fixture. The two legacy initializers create the databases independently and set their original markers.

## Native execution after approval

Use the already-installed Android development client. Start both shells in the repository root. Isolate the disposable AVD from networks first. The runner checks airplane mode, disabled Wi-Fi, interface flags and addresses, Android active networks, IPv4 and IPv6 route tables and policy rules, and the dedicated ADB reverse mapping. It accepts only the observed loopback and Android dummy routes. Both kernel lookups for documentation-range addresses must report network unreachable. The lookup commands do not transmit packets. Any other route or unexpected output stops the run.

In the first PowerShell shell, create a run nonce and start the standalone Metro project:

```powershell
$env:EXPO_PUBLIC_STAGE_4D1_RUN = [Guid]::NewGuid().ToString('N')
$env:EXPO_PUBLIC_STAGE_4D1_RUN
node .\node_modules\expo\bin\cli start .\scripts\android-template-migration --dev-client --localhost --port 8082
```

In the second shell, verify the AVD before changing device state. Use only the exact serial below. If port 8082 is already mapped to a different target or other reverse mappings are present, stop to resolve the conflict before proceeding.

```powershell
if ((adb -s emulator-5556 shell getprop ro.boot.qemu.avd_name).Trim() -ne 'WorkoutTemplateTest') { throw 'Wrong AVD' }
adb -s emulator-5556 reverse --list
adb -s emulator-5556 shell am force-stop com.anonymous.yourFitnessPlan
adb -s emulator-5556 shell cmd connectivity airplane-mode enable
adb -s emulator-5556 shell svc wifi disable
adb -s emulator-5556 shell svc data disable
adb -s emulator-5556 reverse tcp:8082 tcp:8082
$env:EXPO_PUBLIC_STAGE_4D1_RUN = 'paste-the-32-character-nonce-from-the-first-shell'
node .\scripts\android-template-migration\run.cjs --device emulator-5556
```

### Host-only manifest preflight

With the standalone Metro process running, use the same nonce in a second shell and run the request in isolation:

```powershell
$env:EXPO_PUBLIC_STAGE_4D1_RUN = 'paste-the-32-character-nonce-from-the-first-shell'
node -e "require('./scripts/android-template-migration/metro-manifest.cjs').requestManifest(process.env.EXPO_PUBLIC_STAGE_4D1_RUN).then(()=>console.log('Standalone manifest verified'),error=>{console.error(error.message);process.exitCode=1})"
```

This command does not use ADB or launch a runtime. Metro's `/status` can respond before a manifest is available. The preflight reports connection, response-header, or response-body timeouts and rejects redirects, invalid JSON, and mismatches. Run the native command only when the preflight succeeds. The native runner performs its own verification before launch.

The runner checks that the installed package is stopped and that the manifest identifies the standalone Android entry, the nonce, and port 8082. It launches the verified URL explicitly on emulator-5556. It accepts a report only from one PID on that serial with that nonce. The entry imports the production migration and Expo SQLite. It has no app-root, auth, AsyncStorage, Supabase, or sync imports.

The scenario rejects occupied database paths or SQLite sidecars before opening. It uses a separate filename for each upgrade, closes each connection and verifies the exact path before deletion. If the process crashes or closing fails, a disposable file can remain. Investigate that filename before retrying with a new nonce.

After the test, force-stop the development package on emulator-5556, remove the reverse mapping if this run added it, stop the standalone Metro process, and restore the AVD's prior network settings. Do not reopen the normal app as part of this test.
