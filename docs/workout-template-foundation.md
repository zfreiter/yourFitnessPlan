# Workout templates: Stage 1 foundation

Implemented on `feature/workout-session-polish`. This stage adds explicit version-1 content DTOs, validation and pure transformations only. There are no template tables, migrations, Supabase changes, UI changes, synchronization triggers, planned/actual columns, program analytics or persisted provenance.

## Files

- `types/interfaces/workoutTemplate.ts`: versioned, readonly blueprint DTOs and the copy options contract.
- `utils/workoutTemplateValidation.ts`: typed validation errors and strict structural, numeric, ordering and relationship checks.
- `utils/workoutTemplates.ts`: `workoutToTemplateContent`, `templateToCreateWorkoutForm`, missing-catalog reporting and ID-factory protection.
- `utils/__tests__/workoutTemplates.test.ts`: strength/cardio/circuit, graph validation, detached copying and error regressions.
- This document: API, assumptions, measurement conventions and Stage 2 integration requirements.

All previous implementation files and the archival utilities are left unchanged. No commit, push or merge is performed.

## Version-1 content model

`WorkoutTemplateContent` currently contains only `WorkoutTemplateContentV1`, discriminated by `version: 1`. A future payload version requires an explicit new DTO and migration; it must not be treated as version 1 automatically.

The payload contains a starting workout `name`, optional `description` and `duration`, supported `workoutType`, and complete `exercises`, `circuit_rounds` and `cardio_entries` arrays. These are editable starting values with the existing field names, not separate planned/actual measurements. A future template table's display name and other row metadata are outside this stage; the payload name is the starting name of the copied workout.

Exercise, set, circuit, cardio and interval records have payload-local `key` values. Exercise grouping uses `group_key`, `group_type`, `circuit_key` and `round_number`. No workout parent IDs or owner IDs occur in content. Exercise catalog references remain in `exercise_id`; null explicitly represents an unresolved reference whose descriptive snapshot is retained.

The readonly TypeScript interfaces communicate snapshot intent. They do not freeze objects at runtime. Both transformations allocate their own nested containers, and tests also exercise fully frozen input graphs.

## Pure API

```typescript
const content = workoutToTemplateContent(workoutOrCreateForm);

validateWorkoutTemplateContent(JSON.parse(storedJson));

const form = templateToCreateWorkoutForm(content, {
  destinationWorkoutId: currentCreateForm.id,
  scheduledDatetime: currentCreateForm.scheduled_datetime,
  availableExerciseIds: locallyAvailableCatalogIds,
  createId: Crypto.randomUUID,
});
```

The example illustrates a future caller. This stage does not wire these functions into the app. The functions do not read a database, authenticated session, clock, network, form controller or random-number source. The caller supplies the date, local catalog snapshot and ID factory. Supplying an injected globally fresh UUID factory keeps the module independent of Expo/native APIs and makes transformations deterministic for a given sequence of supplied IDs.

`workoutToTemplateContent` accepts a `Workout` or `CreateWorkoutForm`. It validates the source graph's IDs and parent references and extracts an allowlisted snapshot. It ignores workout scheduling, ownership, completion, recorded average heart rate, perceived effort, timestamps, sync/recovery fields and other nonreusable properties. Catalog references and descriptive/measurement values are preserved. Source workout dates are not validated because they are deliberately not reused.

Extraction creates deterministic portable keys rather than retaining persisted workout IDs. It preserves the visible array sequence and canonicalizes numeric positions: zero-based exercise order, one-based set/cardio/interval order. Legacy gaps or stale numeric positions are not used to sort away the form's current visible ordering. Circuit `round_number` is a repeat count and is never renumbered as an array position.

`templateToCreateWorkoutForm` validates the unknown payload and selected destination date before allocating IDs. It preserves the destination workout ID and the exact supplied date/time string, including its timezone or local representation. There is no fallback to today. It never calls RHF reset or a persistence service; its return value is simply a detached `CreateWorkoutForm`.

Every copied entity gets a new ID. A supersetted/compound pair gets one fresh shared group ID. Circuit metadata gets one fresh ID per circuit, reused as both `group_id` and `circuit_id` on its exercises. All workout/exercise/cardio parent references are rebuilt. Catalog IDs are preserved rather than regenerated. A faulty ID factory that returns empty, duplicate or known reserved IDs fails with `WorkoutTemplateCopyError`; it is not silently retried. Across calls, global freshness is the caller's UUID-factory responsibility, not a hidden global registry inside the pure function.

## Reset and blank-value policy

| Field | Copied form behavior |
| --- | --- |
| Name, description, duration | Reusable starting values |
| Reps, weight, set time/distance, warmup/max type | Preserved, including zero and values for currently inactive units |
| Cardio duration/distance/calories, zone, finisher, notes | Preserved as editable starting values |
| Interval values and notes, circuit repeats/rest/notes | Preserved |
| `is_completed` / `completed_at` | `0` / `null` |
| `perceived_effort` | `easy`, matching the current empty Create Workout default |
| Recorded cardio `heart_rate_avg` | `null` |
| Ownership and source/provenance metadata | Absent; normal authenticated creation assigns ownership later |

The performance-only reset policy treats perceived effort and recorded average heart rate as session facts. It does not clear logged numeric values such as weight, duration or calories: the approved behavior is to reuse them as editable starting values.

Nullable blank measurements remain representable in the DTO. When adapting to existing form types, blank set/interval numeric fields and optional descriptive text normalize from null to undefined. Root duration defaults to zero. Cardio fields retain their existing nullable representation. Zero never becomes blank and no nonblank numeric value is scaled, rounded or converted.

## Validation and missing catalog entries

`validateWorkoutTemplateContent` validates without mutation or coercion. It rejects unsupported/missing versions, unsupported workout types, unknown version-1 fields, non-plain objects, sparse/non-array collections, duplicate/colliding entity keys, malformed units/flags/strings, negative/non-finite measurements and fractional reps/counts/orders. Optional numeric blanks are allowed. Orders in a stored payload must already match canonical array positions.

Grouping validation reuses `buildExerciseMovementBlocks`: paired groups contain exactly two contiguous exercises, group types agree and standalone exercises carry no group/circuit references. Circuit exercises must reference existing metadata using the same group/circuit key and repeat count. Every circuit must have at least one exercise. One-member circuits and exercise lists with no sets are supported, consistent with existing graph rules. Cardio activities/zones/modes are validated; interval mode requires intervals, while simple mode has no intervals.

Structural validation deliberately does not consult catalog storage. An absent source reference is retained as `exercise_id: null`, and an unavailable but syntactically valid catalog ID remains intact. Application requires an explicit local catalog-ID set. Null or unavailable references produce `MissingTemplateExercisesError` with each affected exercise key, catalog ID and name before any destination IDs are allocated. The caller can offer replacement/resolution. Neither catalog rows nor fake catalog IDs are created, and names are not used to guess catalog matches.

`WorkoutTemplateValidationError` reports a path and either `INVALID_TEMPLATE` or `UNSUPPORTED_TEMPLATE_VERSION`. Version-1 payloads reject completion/history/owner/foreign-parent fields rather than silently persisting them. Source-workout extraction instead intentionally allowlists reusable fields, ignoring unrelated metadata while rejecting foreign parent references and malformed graphs.

## Existing measurement conventions

This stage records observed conventions without inventing a universal storage-unit contract:

- `validUnits` contains measurement dimensions (`reps`, `weight`, `time`, `distance`), not kg/lb/km/mile unit declarations.
- Workout duration is displayed as minutes by `durationWheelPicker.tsx`.
- The cardio picker labels entry duration in minutes, distance in km, interval work/rest in seconds and interval distance in km. Its recorded average heart rate is labelled BPM.
- Strength autofill inputs explicitly label weight as lbs. Generic strength/circuit set inputs label weight/time/distance without consistently specifying physical units.
- `unit_system` exists in user preferences and `unitSystemConversions.ts` exposes conversion helpers, but exercise sets do not carry a per-value measurement-system tag. The presence of those helpers is not proof that every editor normalizes values before storage.
- Circuit rest values are already handled by the existing circuit model; template functions copy the raw field unchanged. They do not involve the separate rest-timer millisecond API.

Consequently, template transformations preserve raw values field-for-field and never call unit conversion helpers, infer units from preferences, or reinterpret set values as cardio values. Before a later release introduces preference-driven unit conversion, the storage convention needs an explicit, tested decision. That broader unit migration is not part of template Stage 1.

## Stage 2 requirements and remaining assumptions

There is no blocker to adding local template persistence next. Integration still needs these explicit responsibilities:

1. Add the approved separate owner-scoped SQLite template table and revision/transaction handling. The table/row envelope, outbox and server revisions are not DTO commitments made by this stage. Preserve unknown/unsupported stored payloads rather than silently rewriting them.
2. Validate at read/write boundaries. Supply catalog IDs from the current local catalog; preserve unresolved snapshots and require explicit reference resolution before applying them.
3. The current functions validate complete legal graphs under strength/cardio/circuit types without silently discarding arrays based on the selected type. Before UI application, handle combinations the current type-specific builders do not all display, including cardio data in circuit payloads. Preserve the data or reject application with a clear reason; do not hide or erase it silently.
4. Applying the result will need one atomic form update and synchronization of Create Workout's separate type state. Do not route application through the existing type-picker change handler, which clears the graph. Confirm replacement of meaningful existing form contents.
5. Add creation/template draft protection in its separately reviewed scope. Do not assume saved-workout recovery or `WorkoutSessionProvider` already protects these new unsaved forms. Persisted source-template provenance and program analytics remain deferred.
6. Bind template reads/writes to authenticated ownership and preserve startup/manual-refresh-only synchronization. These pure functions cannot authorize an account or guarantee that a catalog row remains available until the eventual explicit workout transaction.

## Regression validation

Final results: **50 Jest suites passed, 969 tests passed**, including **117 focused template tests**. TypeScript `--noEmit` and `git diff --check` passed.

The focused suite covers all supported workout types and cardio activities; standalone and paired exercises; multiple circuits; complete nested values; ordering normalization; JSON roundtrips; performance resets; frozen inputs; detached objects and identifiers across repeated copying; missing catalog references; invalid ID factories; unsupported versions; malformed source graphs and payloads; duplicate keys; foreign parents; sparse arrays; invalid numbers/units; and incomplete/noncontiguous relationships.

```powershell
node --experimental-sqlite node_modules/jest/bin/jest.js --runInBand --watchAll=false --silent
node node_modules/typescript/bin/tsc --noEmit --pretty false
git diff --check
```

No Android/UI verification is claimed for this stage: the foundation has no UI or native persistence integration yet.
