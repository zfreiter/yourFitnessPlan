-- Stage 4B.1. Run this single, catalog-only SELECT in the intended test project's SQL Editor.
-- It reads no application or auth rows and does not print function bodies or column defaults.
-- Each output row is an inventory section. Empty sections are returned as [].
WITH
expected_public_tables(name) AS (
  VALUES ('profiles'), ('workouts'), ('workout_exercises'), ('exercise_sets'),
    ('circuit_rounds'), ('cardio_entries'), ('cardio_intervals'), ('exercises'),
    ('workout_templates'), ('workout_template_outbox'), ('workout_template_mutation_receipts')
),
relations AS (
  SELECT c.oid, n.oid AS schema_oid, n.nspname AS schema_name, c.relname AS name,
    c.relkind, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND (
      (n.nspname = 'public' AND c.relname IN (SELECT name FROM expected_public_tables))
      OR (n.nspname = 'auth' AND c.relname = 'users')
      OR (n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname !~ '^pg_' AND c.relname ~* 'template')
    )
),
constraints AS (
  SELECT c.oid, c.conrelid, c.confrelid, c.conname, c.contype, c.convalidated
  FROM pg_catalog.pg_constraint AS c
  WHERE c.contype IN ('p', 'u', 'f', 'c', 'x')
    AND (c.conrelid IN (SELECT oid FROM relations)
      OR (c.contype = 'f' AND c.confrelid IN (SELECT oid FROM relations)))
),
trigger_functions AS (
  SELECT t.tgrelid, t.tgfoid, t.tgname, t.tgenabled
  FROM pg_catalog.pg_trigger AS t
  WHERE NOT t.tgisinternal AND t.tgrelid IN (SELECT oid FROM relations)
),
routines AS (
  SELECT p.oid, n.oid AS schema_oid, n.nspname AS schema_name, p.proname AS name,
    p.prokind, p.proowner, p.proacl, p.prosecdef
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE p.prokind IN ('f', 'p')
    AND (p.oid IN (SELECT tgfoid FROM trigger_functions)
      OR (n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
        AND p.proname ~* '(template|workout|profile)')
      OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend AS d
        JOIN pg_catalog.pg_policy AS pol ON pol.oid = d.objid
        WHERE d.classid = 'pg_catalog.pg_policy'::regclass
          AND d.refclassid = 'pg_catalog.pg_proc'::regclass AND d.refobjid = p.oid
          AND pol.polrelid IN (SELECT oid FROM relations)
      ))
),
client_roles AS (
  SELECT oid, rolname, rolbypassrls
  FROM pg_catalog.pg_roles
  WHERE rolname IN ('anon', 'authenticated', 'service_role')
),
sections(name) AS (
  VALUES ('expected_public_tables'), ('relations'), ('columns'), ('constraints'), ('indexes'),
    ('rls_policies'), ('client_table_access'), ('table_grants'), ('column_grants'), ('default_grants'),
    ('routines'), ('client_routine_access'), ('routine_grants'), ('triggers')
),
items(section, detail) AS (
  SELECT 'expected_public_tables', jsonb_build_object('name', e.name, 'kind', r.relkind,
    'table_exists', coalesce(r.relkind IN ('r', 'p'), false))
  FROM expected_public_tables AS e LEFT JOIN relations AS r ON r.schema_name = 'public' AND r.name = e.name
  UNION ALL
  SELECT 'relations', jsonb_build_object('schema', r.schema_name, 'name', r.name, 'kind', r.relkind,
    'rls_enabled', r.relrowsecurity, 'rls_forced', r.relforcerowsecurity)
  FROM relations AS r
  UNION ALL
  SELECT 'columns', jsonb_build_object('relation', format('%I.%I', r.schema_name, r.name),
    'position', a.attnum, 'name', a.attname, 'type', pg_catalog.format_type(a.atttypid, a.atttypmod),
    'not_null', a.attnotnull, 'has_default', a.atthasdef, 'identity', nullif(a.attidentity, ''),
    'generated', nullif(a.attgenerated, ''))
  FROM relations AS r JOIN pg_catalog.pg_attribute AS a ON a.attrelid = r.oid
  WHERE a.attnum > 0 AND NOT a.attisdropped AND (r.schema_name <> 'auth' OR a.attname = 'id')
  UNION ALL
  SELECT 'constraints', jsonb_build_object('relation', format('%I.%I', n.nspname, c.relname),
    'name', k.conname, 'type', k.contype, 'validated', k.convalidated,
    'definition', pg_catalog.pg_get_constraintdef(k.oid))
  FROM constraints AS k JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  UNION ALL
  SELECT 'indexes', jsonb_build_object('relation', format('%I.%I', r.schema_name, r.name),
    'name', c.relname, 'unique', i.indisunique, 'valid', i.indisvalid,
    'definition', pg_catalog.pg_get_indexdef(i.indexrelid))
  FROM relations AS r JOIN pg_catalog.pg_index AS i ON i.indrelid = r.oid
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  WHERE r.schema_name <> 'auth'
  UNION ALL
  SELECT 'rls_policies', jsonb_build_object('relation', format('%I.%I', p.schemaname, p.tablename),
    'name', p.policyname, 'roles', p.roles, 'command', p.cmd, 'mode', p.permissive,
    'using', p.qual, 'with_check', p.with_check)
  FROM pg_catalog.pg_policies AS p JOIN relations AS r ON r.schema_name = p.schemaname AND r.name = p.tablename
  UNION ALL
  SELECT 'client_table_access', jsonb_build_object('relation', format('%I.%I', r.schema_name, r.name),
    'role', a.rolname, 'bypass_rls', a.rolbypassrls, 'is_relation_owner', r.relowner = a.oid,
    'schema_usage', pg_catalog.has_schema_privilege(a.oid, r.schema_oid, 'USAGE'),
    'select', pg_catalog.has_table_privilege(a.oid, r.oid, 'SELECT'),
    'insert', pg_catalog.has_table_privilege(a.oid, r.oid, 'INSERT'),
    'update', pg_catalog.has_table_privilege(a.oid, r.oid, 'UPDATE'),
    'delete', pg_catalog.has_table_privilege(a.oid, r.oid, 'DELETE'),
    'truncate', pg_catalog.has_table_privilege(a.oid, r.oid, 'TRUNCATE'),
    'insert_any_column', pg_catalog.has_any_column_privilege(a.oid, r.oid, 'INSERT'),
    'update_any_column', pg_catalog.has_any_column_privilege(a.oid, r.oid, 'UPDATE'))
  FROM relations AS r CROSS JOIN client_roles AS a
  UNION ALL
  SELECT 'table_grants', jsonb_build_object('relation', format('%I.%I', r.schema_name, r.name),
    'grantee', CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(g.grantee) END,
    'privilege', g.privilege_type, 'grantable', g.is_grantable)
  FROM relations AS r
  CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(r.relacl, pg_catalog.acldefault('r', r.relowner))) AS g
  UNION ALL
  SELECT 'column_grants', jsonb_build_object('relation', format('%I.%I', r.schema_name, r.name),
    'column', a.attname, 'grantee', CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(g.grantee) END,
    'privilege', g.privilege_type, 'grantable', g.is_grantable)
  FROM relations AS r JOIN pg_catalog.pg_attribute AS a ON a.attrelid = r.oid
  CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) AS g
  WHERE a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'default_grants', jsonb_build_object('schema', coalesce(n.nspname, '(global default)'),
    'creating_role', pg_catalog.pg_get_userbyid(d.defaclrole), 'object_kind', d.defaclobjtype,
    'grantee', CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(g.grantee) END,
    'privilege', g.privilege_type, 'grantable', g.is_grantable)
  FROM pg_catalog.pg_default_acl AS d LEFT JOIN pg_catalog.pg_namespace AS n ON n.oid = d.defaclnamespace
  LEFT JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) AS g ON true
  WHERE d.defaclobjtype IN ('r', 'f', 'S') AND (d.defaclnamespace = 0 OR n.nspname = 'public'
    OR d.defaclnamespace IN (SELECT schema_oid FROM relations UNION SELECT schema_oid FROM routines))
  UNION ALL
  SELECT 'routines', jsonb_build_object('schema', r.schema_name, 'name', r.name,
    'arguments', pg_catalog.pg_get_function_identity_arguments(r.oid), 'kind', r.prokind,
    'owner_role', pg_catalog.pg_get_userbyid(r.proowner), 'security_definer', r.prosecdef)
  FROM routines AS r
  UNION ALL
  SELECT 'client_routine_access', jsonb_build_object('schema', r.schema_name, 'name', r.name,
    'arguments', pg_catalog.pg_get_function_identity_arguments(r.oid), 'role', a.rolname,
    'schema_usage', pg_catalog.has_schema_privilege(a.oid, r.schema_oid, 'USAGE'),
    'execute', pg_catalog.has_function_privilege(a.oid, r.oid, 'EXECUTE'))
  FROM routines AS r CROSS JOIN client_roles AS a
  UNION ALL
  SELECT 'routine_grants', jsonb_build_object('schema', r.schema_name, 'name', r.name,
    'arguments', pg_catalog.pg_get_function_identity_arguments(r.oid),
    'grantee', CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(g.grantee) END,
    'privilege', g.privilege_type, 'grantable', g.is_grantable)
  FROM routines AS r
  CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(r.proacl, pg_catalog.acldefault('f', r.proowner))) AS g
  UNION ALL
  SELECT 'triggers', jsonb_build_object('relation', format('%I.%I', r.schema_name, r.name),
    'name', t.tgname, 'enabled_mode', t.tgenabled, 'function', format('%I.%I', f.schema_name, f.name))
  FROM trigger_functions AS t JOIN relations AS r ON r.oid = t.tgrelid JOIN routines AS f ON f.oid = t.tgfoid
)
SELECT s.name AS section,
  coalesce(jsonb_agg(i.detail ORDER BY i.detail::text) FILTER (WHERE i.detail IS NOT NULL), '[]'::jsonb) AS inventory
FROM sections AS s LEFT JOIN items AS i ON i.section = s.name
GROUP BY s.name
ORDER BY s.name;
