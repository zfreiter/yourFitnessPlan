// Historical DDL and initializer. See the fixture provenance in README.md.
const WORKOUT_TEMPLATE_SCHEMA_VERSION = 2;
const WORKOUT_TEMPLATE_SCHEMA_KEY = "workout-template-schema-version";
const WORKOUT_TEMPLATE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS workout_templates (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    description TEXT,
    workout_type TEXT NOT NULL CHECK(workout_type IN ('strength','cardio','circuit')),
    payload_version INTEGER NOT NULL CHECK(payload_version > 0),
    content_json TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision >= 1 AND revision <= 9007199254740991),
    revision_id TEXT NOT NULL UNIQUE,
    server_revision INTEGER CHECK(server_revision IS NULL OR server_revision >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    UNIQUE(id, user_id),
    FOREIGN KEY(user_id) REFERENCES profiles(id)
  )`,
  `CREATE INDEX IF NOT EXISTS workout_templates_owner_active
    ON workout_templates(user_id, deleted_at, name COLLATE NOCASE, id)`,
  `CREATE TABLE IF NOT EXISTS workout_template_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mutation_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    template_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK(operation IN ('create','update','delete')),
    base_revision INTEGER NOT NULL CHECK(base_revision >= 0),
    revision INTEGER NOT NULL CHECK(revision = base_revision + 1),
    revision_id TEXT NOT NULL UNIQUE,
    envelope_version INTEGER NOT NULL CHECK(envelope_version > 0),
    snapshot_json TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','in_flight','acknowledged','conflict')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
    created_at TEXT NOT NULL,
    UNIQUE(user_id, template_id, revision),
    FOREIGN KEY(template_id, user_id) REFERENCES workout_templates(id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS workout_template_outbox_owner_pending
    ON workout_template_outbox(user_id, state, id)`,
];

const uploadSchema = `CREATE TABLE IF NOT EXISTS workout_template_uploads (
  mutation_id TEXT PRIMARY KEY NOT NULL REFERENCES workout_template_outbox(mutation_id) ON DELETE CASCADE,
  request_json TEXT NOT NULL,
  receipt_json TEXT,
  accepted_server_revision INTEGER CHECK(accepted_server_revision BETWEEN 1 AND 9007199254740991),
  last_failure TEXT CHECK(last_failure IN ('retryable', 'conflict')),
  CHECK((receipt_json IS NULL) = (accepted_server_revision IS NULL)),
  CHECK(receipt_json IS NULL OR last_failure IS NULL)
)`;

/** Add upload state without rewriting template rows or immutable outbox snapshots. */
async function initializeWorkoutTemplateSchema(db) {
  await db.withExclusiveTransactionAsync(async transaction => {
    const current = await transaction.getFirstAsync("SELECT value FROM app_meta WHERE key = ?", [WORKOUT_TEMPLATE_SCHEMA_KEY]);
    const version = String(WORKOUT_TEMPLATE_SCHEMA_VERSION);
    if (current && current.value !== "1" && current.value !== version) {
      throw new Error("Unsupported workout template database version; use a compatible app version");
    }
    for (const statement of WORKOUT_TEMPLATE_SCHEMA_STATEMENTS) await transaction.execAsync(statement);
    await transaction.execAsync(uploadSchema);
    await transaction.runAsync("INSERT INTO app_meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value", [WORKOUT_TEMPLATE_SCHEMA_KEY, version]);
  });
}

module.exports = initializeWorkoutTemplateSchema;
