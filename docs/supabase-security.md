# Supabase security

**Deployment record for #029-A through #029-F.** Returned database metadata confirmed the effective grants, row-level security (RLS) policies and constraints described below. Live authorization and application regression tests remain pending under **#029-H**. The investigation demonstrated no successful exploit. These findings do not establish the security of the entire database or application.

The [template migration proposal](stage-4b-workout-template-migration.proposed.sql) and [template verification notes](stage-4b-workout-template-verification.md) provide design context. The deployed state below comes from the returned verification results. Constraint fragments describe existing objects and are illustrative only.

## #029-A — Effective client privileges

For ordinary clients, both the database privilege and the applicable RLS policy must allow a table operation. A policy alone cannot grant access. A table grant alone does not authorize every row.

| Public object | anon | authenticated |
|---|---|---|
| activities | None | None |
| cardio_entries | None | SELECT, INSERT, UPDATE, DELETE |
| cardio_intervals | None | SELECT, INSERT, UPDATE, DELETE |
| circuit_rounds | None | SELECT, INSERT, UPDATE, DELETE |
| current_training_maxes | None | None |
| exercise_sets | None | SELECT, INSERT, UPDATE, DELETE |
| exercises | SELECT | SELECT |
| profiles | None | SELECT, UPDATE |
| training_max_history | None | SELECT, INSERT |
| user_preferences | None | SELECT, INSERT, UPDATE |
| weight_history | None | None |
| workout_exercises | None | SELECT, INSERT, UPDATE, DELETE |
| workout_template_mutation_receipts | None | None |
| workout_templates | None | SELECT |
| workouts | None | SELECT, INSERT, UPDATE, DELETE |

Neither client role has `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN`, unintended column privileges or grant options on these objects. The exercise catalog needs anonymous SELECT because [application initialization](../context/AppInitContext.tsx) can seed SQLite before login. The `current_training_maxes` view remains deployed with `security_invoker` enabled and no direct client access. The restricted legacy tables `activities` and `weight_history` remain deployed without new application functionality.

Existing `postgres` and `service_role` permissions were preserved. On the thirteen previously broadly granted objects, `service_role` retains all eight table privileges. It has no direct privileges on `workout_templates` or `workout_template_mutation_receipts`. **The service role bypasses RLS. Never expose its credentials to the application.**

## #029-B — Row authorization

All fourteen public tables have RLS enabled and FORCE RLS disabled. Removing the INSERT policy on `profiles`, DELETE policy on `user_preferences` and UPDATE and DELETE policies on `training_max_history` left **41 policies**. The rules below summarize authorization without specifying policy names or SQL expressions.

| Resource | Authorization |
|---|---|
| `exercises` | Public SELECT. |
| `profiles` | Authenticated users can read and update the profile whose ID matches their identity. Registration creates profiles through a backend trigger. |
| `user_preferences` | SELECT, INSERT and UPDATE require the user's own `user_id`. Initialization and theme upserts need write access. |
| `training_max_history` | SELECT and INSERT require the user's own `user_id`. History is append-only for ordinary clients. |
| `workouts` | Owners may create, read, update and delete their own workouts. |
| `workout_exercises`, `circuit_rounds`, `cardio_entries` | All four operations require ownership through the parent workout. |
| `exercise_sets`, `cardio_intervals` | All four operations require workout ownership through the corresponding workout exercise or cardio entry. |
| `workout_templates` | SELECT requires ownership and a nonanonymous session JWT. |
| `workout_template_mutation_receipts` | No client policies. |
| `activities`, `weight_history` | Existing ownership policies remain in place. Neither client role has effective table grants. |

## #029-C — Function execution and triggers

All nine functions are owned by `postgres`. The four public functions use `SECURITY DEFINER`. The five functions in `workout_template_internal` use `SECURITY INVOKER`.

| Function | anon | authenticated | service_role | postgres | PUBLIC |
|---|---|---|---|---|---|
| `public.handle_new_user()` | No | No | Yes | Yes | No |
| `public.rls_auto_enable()` | No | No | Yes | Yes | No |
| `public.update_updated_at_column()` | No | No | Yes | Yes | No |
| `public.apply_workout_template_mutation_v1(...)` | No | Yes | No | Yes | No |
| `workout_template_internal.check_object` | No | No | No | Yes | No |
| `workout_template_internal.check_values` | No | No | No | Yes | No |
| `workout_template_internal.nonblank` | No | No | No | Yes | No |
| `workout_template_internal.trim_js` | No | No | No | Yes | No |
| `workout_template_internal.validate_v1` | No | No | No | Yes | No |

The template RPC verifies the expected owner against the authenticated identity and rejects anonymous sessions. It validates mutation inputs and template documents, checks revision and predecessor expectations, and uses owner-scoped mutation receipts to recognize matching retries and reject conflicting reuse of a mutation ID. Clients cannot write templates or access receipts directly.

All three ordinary triggers remained enabled.

| Relation | Trigger | Function |
|---|---|---|
| `auth.users` | `on_auth_user_created` | `public.handle_new_user()` |
| `public.profiles` | `update_profiles_updated_at` | `public.update_updated_at_column()` |
| `public.user_preferences` | `update_user_preferences_updated_at` | `public.update_updated_at_column()` |

All seven event triggers remained enabled. `ensure_rls` calls `public.rls_auto_enable()`. The other six are Supabase-managed and were unchanged. Trigger metadata establishes configuration only. Live registration and timestamp behavior still require testing.

## #029-D — Circuit membership

PostgreSQL 17.6 supports the deployed constraints. On `public.circuit_rounds`, `circuit_rounds_id_workout_id_key` enforces `UNIQUE (id, workout_id)`. On `public.workout_exercises`, the replacement retained the name `workout_exercises_circuit_id_fkey`.

```sql
FOREIGN KEY (circuit_id, workout_id)
REFERENCES public.circuit_rounds(id, workout_id)
ON DELETE SET NULL (circuit_id)
```

An exercise and its associated round must belong to the same workout. A nullable `circuit_id` supports ordinary noncircuit exercises. Deleting a round clears only `circuit_id` and preserves the non-nullable `workout_id`. Workout deletion cascades are unchanged. No redundant single-column circuit foreign key remains.

Data integrity checks passed before and after deployment. The [workout service](../services/workoutService.ts) and [sync coordinator](../services/syncService.ts) were reviewed for compatible creation, update and deletion ordering, including inserting rounds before dependent exercises. Live PostgREST relationship resolution and application behavior remain pending.

## #029-E — Weight history ownership

The incorrect foreign key on `public.weight_history.id` was removed. The deployed replacement links the owner to the profile.

```sql
CONSTRAINT weight_history_user_id_fkey
FOREIGN KEY (user_id)
REFERENCES public.profiles(id)
ON UPDATE CASCADE
ON DELETE CASCADE
```

The primary key remains `id`. The non-nullable UUID `user_id` permits multiple historical records per user. RLS remains enabled, neither client role has table privileges, and existing `service_role` permissions are preserved. This correction introduced no weight history feature or synchronization.

## #029-F — Defaults for future objects

Defaults depend on the role creating an object. Review existing object permissions separately.

- **Created by `postgres` in `public`.** Neither `anon` nor `authenticated` receives default table or sequence privileges or default function execution. Existing `postgres` and `service_role` defaults are preserved.
- **Created by `postgres` across all schemas.** `PUBLIC` no longer receives default EXECUTE on future functions. The owner retains execution. Explicit schema-specific grants can still provide execution.
- **Preserved configurations.** Existing `postgres` defaults in `storage` and `supabase_admin` defaults in `public`, `extensions`, `graphql`, `graphql_public` and `realtime` remain unchanged. `supabase_admin` retains the built-in global `PUBLIC` function execution default. The current administrative role lacks the membership needed to modify those defaults. No managed-role elevation was attempted. Supabase-managed defaults remain outside the approved scope.

The disposable-object transaction was designed to check new table, sequence and function permissions, cross-schema restrictions on `PUBLIC` execution, automatic RLS enablement and continued administrative access. Returned results confirm the deployed defaults and absence of disposable objects. Transaction success and execution of the internal checks are inferred from that resulting state. Neither was independently observed.

## Application synchronization contract

SQLite persists edits immediately. Workout synchronization runs only at application startup and explicit manual refresh. Do not synchronize workouts per mutation, on reconnect or through a background retry. Keep profile, preference, training max and workout stages independent. Preserve account isolation and pending local changes, and avoid unnecessary remote calls.

The [training max stage](../services/trainingMaxSync.ts) uses duplicate-ignore inserts and verifies records against retrieved history before acknowledgment. Preserve SELECT access for returned records and reconciliation. [Direct theme reads and writes](../context/colorThemeContext.tsx) remain an exception pending the separate #006-D review.

## Mandatory checklist for future database changes

- [ ] Obtain explicit approval before deployment. Use transactional migrations with appropriate rollback safeguards.
- [ ] Enable and verify RLS for every new application table. Grant only the client privileges required by approved operations.
- [ ] Verify ownership through direct and indirect relationships. Check INSERT and UPDATE policies against proposed row values, including changes to parent references.
- [ ] Review each `SECURITY DEFINER` function's owner, fixed search path and execution grants.
- [ ] Check view `security_invoker` behavior and underlying object permissions.
- [ ] Enforce relationship integrity with appropriate constraints.
- [ ] Preserve administrative and managed-role access unless a separate change is approved.
- [ ] Verify effective privileges, including inherited roles, `PUBLIC`, column grants and creator-specific defaults.
- [ ] Test authorized, unauthorized and cross-account operations. Verify compatibility with existing clients and the synchronization contract above.
- [ ] Document the deployed changes, verification evidence and remaining limitations.
- [ ] Never commit service-role credentials, access tokens or personal data.

## Outstanding verification and separate findings

- **#029-H** still requires live authorization and application regression tests, including registration, timestamp triggers, circuit relationships and account isolation. External applications, older clients and backend jobs were not independently verified.
- **Generic workout updates** can acknowledge an error-free response without confirming affected rows in the [sync coordinator](../services/syncService.ts). This remains unresolved after #029-A through #029-F.
- **Account deletion** still has an unimplemented [submission handler](../features/settings/account/deleteAccount.tsx). This is a separate functional finding.
