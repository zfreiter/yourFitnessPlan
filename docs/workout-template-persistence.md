# Local workout template persistence (Stage 2)

Templates are local reusable blueprints. This stage adds storage and a dedicated durable outbox; it adds no UI, remote tables, sender, network requests, or synchronization triggers. Existing workout synchronization and recovery are unchanged.

## Database

`getDB()` runs the additive template migration after the existing core schema. An exclusive transaction creates the new tables/indexes and records `workout-template-schema-version=1` in `app_meta`. Repeated initialization preserves data. Unsupported migration versions fail safely. Failed initialization closes the handle and permits a later fresh open. Existing workout tables are never rebuilt. The explicit destructive reset helper includes the new tables to respect foreign-key dependencies; it is not used by initialization or verification.

- `workout_templates`: globally unique ID, owner profile ID, library name/description, workout type, payload version and JSON, positive local revision, unique revision ID, reserved nullable server revision, creation/update timestamps, deletion tombstone. Indexed by owner, deletion status and name.
- `workout_template_outbox`: ordered durable ID, unique mutation ID, owner/template composite foreign key, operation, base/new local revisions, unique revision ID, envelope version, full immutable JSON snapshot, state, attempt count and creation time. Indexed by owner/state/order, with one operation per template revision.

Every mutation and its outbox insertion use the existing exclusive local transaction wrapper. Updates/deletions compare the mandatory expected revision inside that transaction and also constrain the SQL mutation by owner/revision. Outbox failure rolls back the entire mutation. Delete increments the revision and retains content/history; normal reads hide tombstones.

## Service

`workoutTemplateService` exposes:

```ts
create(userId, {id?, name, description?, content})
get(userId, id, {includeDeleted?}?)
list(userId, {includeDeleted?}?)
update(userId, id, expectedRevision, {name?, description?, content?})
duplicate(userId, id, expectedRevision, newName?)
delete(userId, id, expectedRevision)
listOutbox(userId, state?) // pending by default
```

Authenticated callers must supply the actor ID from trusted session state. Payloads cannot override ownership. Missing/foreign mutation targets share an unavailable error. Creation additionally requires a local profile. All reads are owner-scoped, including outbox reads. A caller-supplied create ID can identify an uncertain commit; identity reuse is rejected rather than silently creating or overwriting data. No operation retries automatically.

Conflicts throw `WorkoutTemplateConflictError`; malformed/unsupported stored content or envelopes throw `WorkoutTemplateStoredDataError` and preserve raw evidence. Inputs are validated with Stage 1 validation before serialization and captured before awaiting. Reads validate again. Mutation results are captured inside the committed transaction, avoiding a fallible post-commit reload.

Library `name` is separate from the content's starting workout name. Duplication gets fresh template/revision/mutation IDs and detached content. Portable payload keys remain template-scoped; Stage 1's copy-to-form transformation generates fresh workout child/group IDs when applying a template. Editing either template cannot affect the other. No unit conversions are introduced; see the Stage 1 foundation document.

The outbox retains every revision snapshot, stable mutation identity and ordered base/new local revision chain for a future sender. This stage intentionally has no claim/ack/retry worker or pruning. A future remote design must define idempotent receipts, remote revision mapping and conflict handling; local revision numbers are not remote compare-and-swap tokens. `server_revision` remains null and rows remain pending. Account deletion/retention policy must be defined before remote rollout; templates intentionally prevent accidental cascading loss of pending history.

## Verification and continuation audit

The interrupted implementation already contained the schema, service, atomic outbox, concurrency checks, owner isolation, duplication, tombstones, shared SQL regression driver and disposable Android harness. Completion tightened explicit-null identity rejection and persisted envelope/metadata validation, added startup/failure-retry and harness safety coverage, and documented the API and outbox limitations.

On November 18, 2026, the harness ran against `emulator-5554` using Android Expo SQLite and passed all 10 checks: additive/idempotent upgrade, creation/outbox, revisions/snapshots, stale operations, independent duplication, account isolation, rollback of all mutations when outbox insertion fails, corrupt/unsupported content preservation, tombstones/history, and connection reopen durability. It used the locally authenticated account ID in a separate disposable database, made zero remote-client accesses, did not open `workout.db`, and closed/deleted the fixture database successfully.

To repeat with the existing emulator:

1. Keep the Android development app open, signed into the disposable test account with an unexpired local session, with its normal Metro server on port 8081. No competing editor or template UI is needed.
2. From the repository root run `adb devices`, then `node scripts/verify-android-workout-templates.cjs`.
3. Require `state: completed`, 10 passed checks, `pendingOperations: 5`, zero `remoteAttempts`, `liveDatabaseAccess: false`, and both cleanup flags true. The pending count is fixture-only; its database is deleted afterward.
4. If the host times out, run `node scripts/verify-android-workout-templates.cjs --status` before retrying; a host timeout does not cancel native work. Resolve a running or failed report first.

Automated commands: `node --experimental-sqlite node_modules/jest/bin/jest.js --runInBand --watchAll=false --silent`, `node node_modules/typescript/bin/tsc --noEmit`, and `git diff --check`. Node SQLite is used for SQL/rollback/concurrency regressions; the separate Android execution verifies native transaction behavior. Native lock-contention scheduling across simultaneous physical connections remains outside the deterministic stale-revision Android scenarios.

Completion results: 53 Jest suites and 1,007 tests passed, including 30 template persistence regressions, two database startup/retry tests and six Android harness safety tests. TypeScript `--noEmit` and `git diff --check` passed.

## Stage 4D.2 template download

The standalone downloader reads owner-scoped template rows in template-ID order, including tombstones. It validates each full page before opening an exclusive SQLite transaction. Each transaction rechecks local state, then imports the remote row and its accepted baseline together or records separate conflict evidence. Downloads never acknowledge or create outbox entries. A restarted scan begins at the first template ID and can replay committed pages. Missing rows in a scan have no deletion semantics.

Native historical v1 to v3 and v2 to v3 verification passed on an offline disposable Android AVD using a separately packaged, bundled test entry and the production initializer. Stage 4D.4 passed all six live scenarios on the two disposable installations. Template synchronization runs only at startup and Settings refresh when explicitly enabled. Upload defaults to disabled, and download requires both upload and download opt-in flags.
