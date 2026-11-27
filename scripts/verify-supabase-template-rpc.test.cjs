"use strict";

// Live opt-in: LIVE_TEMPLATE_TEST=1 node --test scripts/verify-supabase-template-rpc.test.cjs
// Configure EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY, and both
// TEMPLATE_TEST_{A,B}_{USER_ID,EMAIL,PASSWORD} triples through the environment.
// Run only after approval for the destination project and its deployed v1 RPC.
// See docs/stage-4b-workout-template-verification.md for the contract.

const { randomUUID } = require("node:crypto");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { isDeepStrictEqual } = require("node:util");

const enabled = process.env.LIVE_TEMPLATE_TEST === "1";
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const rpcName = "apply_workout_template_mutation_v1";

function requireResult(condition, message) {
  if (!condition) throw new Error(message);
}

function requiredEnvironment(name) {
  const value = process.env[name];
  requireResult(value && value.trim(), `Missing environment variable ${name}`);
  return value;
}

function isPublicKey(key) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) return false;
  try {
    return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8")).role === "anon";
  } catch {
    return false;
  }
}

function accountConfig(label) {
  const prefix = `TEMPLATE_TEST_${label}`;
  const id = requiredEnvironment(`${prefix}_USER_ID`);
  requireResult(uuidPattern.test(id), `${prefix}_USER_ID must be a UUID`);
  return {
    label,
    id: id.toLowerCase(),
    email: requiredEnvironment(`${prefix}_EMAIL`),
    password: requiredEnvironment(`${prefix}_PASSWORD`),
  };
}

// SDK errors and response bodies can contain sensitive data. Report fixed labels only.
async function sdkCall(label, action) {
  try {
    return await action();
  } catch {
    throw new Error(`${label} failed before a response was received`);
  }
}

function planTemplate(runId, ownerId, template) {
  const templateId = randomUUID();
  const document = { name: `Stage 4B.2 ${template.workoutType} ${runId}`, description: template.description, content: template.content };
  const request = (operation, revision, predecessor, nextDocument) => ({
    p_expected_owner: ownerId,
    p_mutation_id: randomUUID(),
    p_template_id: templateId,
    p_operation: operation,
    p_expected_server_revision: revision,
    p_expected_predecessor_id: predecessor,
    p_revision_id: randomUUID(),
    p_document: nextDocument,
  });
  const create = request("create", 0, null, document);
  const updatedDocument = { ...document, name: `${document.name} updated` };
  const update = request("update", 1, create.p_revision_id, updatedDocument);
  return {
    workoutType: template.workoutType,
    templateId,
    create,
    crossAccount: request("update", 1, create.p_revision_id, updatedDocument),
    update,
    conflict: request("update", 1, create.p_revision_id, updatedDocument),
    remove: request("delete", 2, update.p_revision_id, null),
  };
}

function assertReceipt(label, response, request, expectedRevision, replayed) {
  const receipt = response.data;
  requireResult(!response.error && receipt?.version === 1 && receipt.owner_id === request.p_expected_owner
    && receipt.template_id === request.p_template_id && receipt.mutation_id === request.p_mutation_id
    && receipt.operation === request.p_operation && receipt.accepted_revision_id === request.p_revision_id
    && receipt.server_revision === expectedRevision && receipt.replayed === replayed
    && typeof receipt.accepted_at === "string" && Number.isFinite(Date.parse(receipt.accepted_at)),
  `${label}: unexpected RPC receipt`);
  return receipt;
}

function assertError(label, response, code, status) {
  const actualStatus = response.status;
  const actualCode = response.error?.code;
  if (actualCode === code && actualStatus === status && response.data === null) return;

  const http = Number.isInteger(actualStatus) && actualStatus >= 100 && actualStatus <= 599 ? actualStatus : "unavailable";
  const sqlstate = typeof actualCode === "string" && /^[0-9A-Z]{5}$/.test(actualCode) ? actualCode : "unavailable";
  const gatewayCode = typeof actualCode === "string" && /^PGRST[0-9X][0-9]{2}$/.test(actualCode) ? ` (PostgREST ${actualCode})` : "";
  const unexpectedData = response.data === null ? "" : "; expected null data";
  throw new Error(`${label}: expected HTTP ${status}, SQLSTATE ${code}; got HTTP ${http}, SQLSTATE ${sqlstate}${gatewayCode}${unexpectedData}`);
}

test("Stage 4B.2 template RPC with two disposable accounts", { skip: enabled ? false : "Set LIVE_TEMPLATE_TEST=1 to opt in" }, async (t) => {
  const configs = [accountConfig("A"), accountConfig("B")];
  requireResult(configs[0].id !== configs[1].id, "The two allowlisted user IDs must differ");
  const url = requiredEnvironment("EXPO_PUBLIC_SUPABASE_URL");
  let endpoint;
  try { endpoint = new URL(url); } catch { throw new Error("Invalid Supabase URL"); }
  requireResult(endpoint.protocol === "https:" && !endpoint.username && !endpoint.password
    && endpoint.pathname === "/" && !endpoint.search && !endpoint.hash, "Supabase URL must be a plain HTTPS origin");
  const key = requiredEnvironment("EXPO_PUBLIC_SUPABASE_ANON_KEY");
  requireResult(isPublicKey(key), "A Supabase publishable or legacy anon key is required");

  const fixtures = require("../docs/stage-4b-workout-template-fixtures.json");
  const creates = fixtures.filter((fixture) => fixture.operation === "create");
  const deleted = fixtures.find((fixture) => fixture.operation === "delete");
  const circuit = creates.find((fixture) => fixture.template.workoutType === "circuit");
  requireResult(creates.length === 3 && creates.some((fixture) => fixture.template.workoutType === "strength")
    && creates.some((fixture) => fixture.template.workoutType === "cardio") && circuit && deleted
    && deleted.template.id === circuit.template.id && isDeepStrictEqual(deleted.template.content, circuit.template.content),
  "Stage 4B fixture contract changed");

  const { createClient } = require("@supabase/supabase-js");
  function openClient() {
    try {
      return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    } catch {
      throw new Error("Could not initialize a Supabase test client");
    }
  }
  const accounts = configs.map((config) => ({ ...config, client: openClient() }));
  const [owner, other] = accounts;
  for (const account of accounts) {
    const { error } = await sdkCall(`Account ${account.label} sign-in`, () => account.client.auth.signInWithPassword({
      email: account.email,
      password: account.password,
    }));
    requireResult(!error, `Account ${account.label} sign-in failed`);
  }

  async function verifyAccounts() {
    for (const account of accounts) {
      const { data, error } = await sdkCall(`Account ${account.label} verification`, () => account.client.auth.getUser());
      requireResult(!error && data?.user?.id?.toLowerCase() === account.id && data.user.is_anonymous !== true,
        `Account ${account.label} does not match its allowlisted user ID`);
    }
  }

  async function mutate(account, label, request) {
    await verifyAccounts();
    return sdkCall(label, () => account.client.rpc(rpcName, request));
  }

  async function readTemplate(account, label, templateId) {
    await verifyAccounts();
    const { data, error } = await sdkCall(label, () => account.client.from("workout_templates")
      .select("owner_id,template_id,name,description,workout_type,payload_version,content,server_revision,accepted_revision_id,deleted_at")
      .eq("owner_id", owner.id).eq("template_id", templateId));
    requireResult(!error && Array.isArray(data) && data.length <= 1, `${label}: unexpected SELECT result`);
    return data[0];
  }

  function assertSaved(label, row, plan, request, revision, document, isDeleted) {
    requireResult(row?.owner_id === owner.id && row.template_id === plan.templateId && row.name === document.name
      && row.description === document.description && row.workout_type === plan.workoutType && row.payload_version === 1
      && row.server_revision === revision && row.accepted_revision_id === request.p_revision_id
      && isDeepStrictEqual(row.content, document.content)
      && (isDeleted ? typeof row.deleted_at === "string" && Number.isFinite(Date.parse(row.deleted_at)) : row.deleted_at === null),
    `${label}: unexpected saved template`);
  }

  await verifyAccounts();
  const runId = randomUUID();
  const plans = creates.map(({ template }) => planTemplate(runId, owner.id, template));
  const directory = mkdtempSync(join(tmpdir(), "stage-4b-template-rpc-"));
  const manifest = join(directory, "manifest.json");
  writeFileSync(manifest, `${JSON.stringify({ runId, ownerId: owner.id, otherAccountId: other.id,
    templates: plans.map(({ workoutType, templateId, ...requests }) => ({ workoutType, templateId,
      mutations: Object.fromEntries(Object.entries(requests).map(([label, request]) => [label, {
        mutationId: request.p_mutation_id, revisionId: request.p_revision_id,
      }])),
    })),
  }, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  t.diagnostic(`Generated UUID manifest: ${manifest}`);

  for (const plan of plans) {
    const label = plan.workoutType;
    requireResult(!await readTemplate(owner, `${label} preflight SELECT`, plan.templateId), `${label}: template ID is already in use`);
    const created = await mutate(owner, `${label} create`, plan.create);
    const firstReceipt = assertReceipt(`${label} create`, created, plan.create, 1, false);
    assertSaved(`${label} owner SELECT`, await readTemplate(owner, `${label} owner SELECT`, plan.templateId),
      plan, plan.create, 1, plan.create.p_document, false);
    requireResult(!await readTemplate(other, `${label} cross-account SELECT`, plan.templateId), `${label}: cross-account SELECT returned a row`);
    assertError(`${label} cross-account mutation`, await mutate(other, `${label} cross-account mutation`, plan.crossAccount), "42501", 403);

    assertReceipt(`${label} update`, await mutate(owner, `${label} update`, plan.update), plan.update, 2, false);
    const replayed = assertReceipt(`${label} create replay`, await mutate(owner, `${label} create replay`, plan.create), plan.create, 1, true);
    requireResult(replayed.accepted_at === firstReceipt.accepted_at, `${label}: replay changed the acceptance timestamp`);
    assertError(`${label} stale revision`, await mutate(owner, `${label} stale revision`, plan.conflict), "PT409", 409);
    assertSaved(`${label} updated SELECT`, await readTemplate(owner, `${label} updated SELECT`, plan.templateId),
      plan, plan.update, 2, plan.update.p_document, false);

    assertReceipt(`${label} soft delete`, await mutate(owner, `${label} soft delete`, plan.remove), plan.remove, 3, false);
    assertSaved(`${label} tombstone SELECT`, await readTemplate(owner, `${label} tombstone SELECT`, plan.templateId),
      plan, plan.remove, 3, plan.update.p_document, true);
    requireResult(!await readTemplate(other, `${label} cross-account tombstone SELECT`, plan.templateId), `${label}: cross-account SELECT returned a tombstone`);
  }
});
