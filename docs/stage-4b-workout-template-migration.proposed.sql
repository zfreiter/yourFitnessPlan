-- Stage 4B.2 proposal. Review and verify in an isolated environment before deployment.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 140000
    OR pg_catalog.current_setting('server_encoding') <> 'UTF8' THEN
    RAISE EXCEPTION 'Template sync requires PostgreSQL 14 or later and UTF8';
  END IF;
END;
$$;

CREATE SCHEMA workout_template_internal;
REVOKE ALL ON SCHEMA workout_template_internal FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.workout_templates (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  template_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) > 0 AND octet_length(name) <= 512),
  description text CHECK (octet_length(description) <= 16384),
  workout_type text NOT NULL CHECK (workout_type IN ('strength', 'cardio', 'circuit')),
  payload_version integer NOT NULL CHECK (payload_version = 1),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object' AND octet_length(content::text) <= 1048576),
  server_revision bigint NOT NULL CHECK (server_revision BETWEEN 1 AND 9007199254740991),
  accepted_revision_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  deleted_at timestamptz,
  PRIMARY KEY (owner_id, template_id),
  CHECK ((content -> 'version' = to_jsonb(payload_version)) IS TRUE),
  CHECK ((content -> 'workoutType' = to_jsonb(workout_type)) IS TRUE)
);

CREATE TABLE public.workout_template_mutation_receipts (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  mutation_id uuid NOT NULL,
  template_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('create', 'update', 'delete')),
  fingerprint_version integer NOT NULL CHECK (fingerprint_version = 1),
  request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
  accepted_revision_id uuid NOT NULL,
  server_revision bigint NOT NULL CHECK (server_revision BETWEEN 1 AND 9007199254740991),
  accepted_at timestamptz NOT NULL,
  PRIMARY KEY (owner_id, mutation_id),
  UNIQUE (owner_id, accepted_revision_id),
  UNIQUE (owner_id, template_id, server_revision),
  FOREIGN KEY (owner_id, template_id) REFERENCES public.workout_templates(owner_id, template_id)
    ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);
-- The template PK serves owner/keyset reads. The receipt version index serves
-- template FK checks and history; both PKs also support owner cascade lookups.

ALTER TABLE public.workout_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workout_template_mutation_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workout_templates, public.workout_template_mutation_receipts
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.workout_templates TO authenticated;
CREATE POLICY workout_templates_owner_select ON public.workout_templates
  FOR SELECT TO authenticated USING (
    owner_id = (SELECT auth.uid())
    AND (SELECT auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
  );

-- All helpers are invoker functions in an unexposed schema. They validate the
-- frozen v1 contract without recoding document content or resolving catalog IDs.
CREATE FUNCTION workout_template_internal.check_object(
  doc jsonb, required text[], optional text[]
) RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF pg_catalog.jsonb_typeof(doc) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template object';
  END IF;
  IF NOT (doc ?& required) OR EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_object_keys(doc) AS field(name)
    WHERE NOT (field.name = ANY (required || optional))
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template object fields';
  END IF;
END;
$$;

-- ECMAScript String.trim whitespace and line terminators, independent of database locale.
CREATE FUNCTION workout_template_internal.trim_js(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.btrim(value,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;

CREATE FUNCTION workout_template_internal.nonblank(v jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(v) = 'string'
    THEN pg_catalog.length(workout_template_internal.trim_js(v #>> '{}')) > 0 ELSE false END;
$$;

CREATE FUNCTION workout_template_internal.check_values(
  doc jsonb, text_fields text[], number_fields text[], integer_fields text[],
  required_numbers text[] DEFAULT ARRAY[]::text[]
) RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  field text;
  v jsonb;
  n numeric;
BEGIN
  FOREACH field IN ARRAY text_fields LOOP
    IF doc ? field AND pg_catalog.jsonb_typeof(doc -> field) NOT IN ('string', 'null') THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template text';
    END IF;
  END LOOP;
  FOREACH field IN ARRAY number_fields || integer_fields LOOP
    v := doc -> field;
    IF v IS NULL OR v = 'null'::jsonb THEN
      IF field = ANY (required_numbers) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'missing required template number';
      END IF;
      CONTINUE;
    END IF;
    IF pg_catalog.jsonb_typeof(v) <> 'number' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template number';
    END IF;
    -- JSONB already stores this scalar as numeric. Keep exact decimal checks
    -- and avoid a text round trip or a potentially overflowing float/int cast.
    n := v::numeric;
    IF n < 0 OR n > 1.7976931348623157e308::numeric OR
      (field = ANY (integer_fields) AND (n <> pg_catalog.trunc(n) OR n > 9007199254740991)) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'template number out of range';
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION workout_template_internal.validate_v1(doc jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  item jsonb;
  child jsonb;
  item_position bigint;
  child_position bigint;
  field text;
  empty_fields constant text[] := ARRAY[]::text[];
BEGIN
  PERFORM workout_template_internal.check_object(doc,
    ARRAY['version','name','workoutType','exercises','circuit_rounds','cardio_entries'],
    ARRAY['description','duration']);
  IF doc -> 'version' IS DISTINCT FROM '1'::jsonb
    OR doc -> 'workoutType' NOT IN ('"strength"'::jsonb, '"cardio"'::jsonb, '"circuit"'::jsonb)
    OR NOT workout_template_internal.nonblank(doc -> 'name') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid v1 template header';
  END IF;
  PERFORM workout_template_internal.check_values(doc, ARRAY['description'], ARRAY['duration'], empty_fields);
  FOREACH field IN ARRAY ARRAY['exercises','circuit_rounds','cardio_entries'] LOOP
    IF pg_catalog.jsonb_typeof(doc -> field) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template collection';
    END IF;
  END LOOP;

  FOR item IN SELECT value FROM pg_catalog.jsonb_array_elements(doc -> 'circuit_rounds') LOOP
    PERFORM workout_template_internal.check_object(item, ARRAY['key','round_number','rest_after_round'], ARRAY['notes']);
    PERFORM workout_template_internal.check_values(item, ARRAY['notes'], ARRAY['rest_after_round'], ARRAY['round_number'],
      ARRAY['rest_after_round','round_number']);
    IF item -> 'round_number' = '0'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid circuit repeat or rest value';
    END IF;
  END LOOP;

  FOR item, item_position IN SELECT value, ordinality FROM pg_catalog.jsonb_array_elements(doc -> 'exercises') WITH ORDINALITY LOOP
    PERFORM workout_template_internal.check_object(item,
      ARRAY['key','exercise_id','exercise_name','validUnits','exercise_order','group_key','group_type','circuit_key','round_number','sets'],
      ARRAY['description','musclesTargeted','equipment']);
    PERFORM workout_template_internal.check_values(item, ARRAY['description'], empty_fields, empty_fields);
    IF NOT workout_template_internal.nonblank(item -> 'exercise_name')
      OR NOT (item -> 'exercise_id' = 'null'::jsonb OR workout_template_internal.nonblank(item -> 'exercise_id'))
      OR item -> 'exercise_order' IS DISTINCT FROM pg_catalog.to_jsonb(item_position - 1)
      OR pg_catalog.jsonb_typeof(item -> 'sets') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template exercise';
    END IF;
    FOREACH field IN ARRAY ARRAY['validUnits','musclesTargeted','equipment'] LOOP
      IF NOT (item ? field) THEN CONTINUE; END IF;
      IF pg_catalog.jsonb_typeof(item -> field) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid exercise string array';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(item -> field) AS entry(value)
        WHERE pg_catalog.jsonb_typeof(entry.value) <> 'string'
          OR (field = 'validUnits' AND entry.value NOT IN ('"reps"'::jsonb, '"weight"'::jsonb, '"time"'::jsonb, '"distance"'::jsonb)))
        OR (field = 'validUnits' AND EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(item -> field) AS entry(value)
          GROUP BY entry.value HAVING count(*) > 1)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid exercise string array entries';
      END IF;
    END LOOP;
    IF item -> 'group_type' = 'null'::jsonb THEN
      IF item -> 'group_key' <> 'null'::jsonb OR item -> 'circuit_key' <> 'null'::jsonb OR item -> 'round_number' <> 'null'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'standalone exercise has group references';
      END IF;
    ELSIF NOT workout_template_internal.nonblank(item -> 'group_key')
      OR item -> 'group_type' NOT IN ('"circuit"'::jsonb, '"superset"'::jsonb, '"compound_set"'::jsonb) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid exercise group';
    ELSIF item -> 'group_type' = '"circuit"'::jsonb THEN
      PERFORM workout_template_internal.check_values(item, empty_fields, empty_fields, ARRAY['round_number'], ARRAY['round_number']);
      IF item -> 'round_number' = '0'::jsonb OR item -> 'circuit_key' IS DISTINCT FROM item -> 'group_key' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid circuit repeat count or mismatched circuit keys';
      END IF;
    ELSIF item -> 'circuit_key' <> 'null'::jsonb OR item -> 'round_number' <> 'null'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'paired exercise has circuit references';
    END IF;

    FOR child, child_position IN SELECT value, ordinality FROM pg_catalog.jsonb_array_elements(item -> 'sets') WITH ORDINALITY LOOP
      PERFORM workout_template_internal.check_object(child, ARRAY['key','set_order','is_warmup','is_max'], ARRAY['reps','weight','time','distance']);
      PERFORM workout_template_internal.check_values(child, empty_fields, ARRAY['weight','time','distance'], ARRAY['reps']);
      IF child -> 'set_order' IS DISTINCT FROM pg_catalog.to_jsonb(child_position)
        OR child -> 'is_warmup' NOT IN ('0'::jsonb, '1'::jsonb) OR child -> 'is_max' NOT IN ('0'::jsonb, '1'::jsonb)
        OR (child -> 'is_warmup' = '1'::jsonb AND child -> 'is_max' = '1'::jsonb) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template set';
      END IF;
    END LOOP;
  END LOOP;

  FOR item, item_position IN SELECT value, ordinality FROM pg_catalog.jsonb_array_elements(doc -> 'cardio_entries') WITH ORDINALITY LOOP
    PERFORM workout_template_internal.check_object(item,
      ARRAY['key','activity','mode','is_finisher','entry_order','intervals'],
      ARRAY['duration','distance','calories','heart_rate_zone','notes']);
    PERFORM workout_template_internal.check_values(item, ARRAY['notes'], ARRAY['duration','distance','calories'], empty_fields);
    IF item -> 'activity' NOT IN ('"run"'::jsonb, '"sprint"'::jsonb, '"bike"'::jsonb, '"row"'::jsonb,
      '"swim"'::jsonb, '"jump_rope"'::jsonb, '"hike"'::jsonb, '"walk"'::jsonb)
      OR item -> 'mode' NOT IN ('"simple"'::jsonb, '"intervals"'::jsonb)
      OR COALESCE(item -> 'heart_rate_zone', 'null'::jsonb) NOT IN ('null'::jsonb, '"z1"'::jsonb, '"z2"'::jsonb, '"z3"'::jsonb, '"z4"'::jsonb, '"z5"'::jsonb)
      OR item -> 'is_finisher' NOT IN ('0'::jsonb, '1'::jsonb)
      OR item -> 'entry_order' IS DISTINCT FROM pg_catalog.to_jsonb(item_position)
      OR pg_catalog.jsonb_typeof(item -> 'intervals') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template cardio entry';
    END IF;
    IF (item -> 'mode' = '"intervals"'::jsonb) <> (pg_catalog.jsonb_array_length(item -> 'intervals') > 0) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cardio intervals do not match the mode';
    END IF;
    FOR child, child_position IN SELECT value, ordinality FROM pg_catalog.jsonb_array_elements(item -> 'intervals') WITH ORDINALITY LOOP
      PERFORM workout_template_internal.check_object(child, ARRAY['key','interval_order'],
        ARRAY['work_duration','rest_duration','distance','calories','notes']);
      PERFORM workout_template_internal.check_values(child, ARRAY['notes'], ARRAY['work_duration','rest_duration','distance','calories'], empty_fields);
      IF child -> 'interval_order' IS DISTINCT FROM pg_catalog.to_jsonb(child_position) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid cardio interval order';
      END IF;
    END LOOP;
  END LOOP;

  IF EXISTS (
    WITH exercises AS (
      SELECT value AS obj, ordinality AS pos FROM pg_catalog.jsonb_array_elements(doc -> 'exercises') WITH ORDINALITY
    ), rounds AS (
      SELECT value AS obj FROM pg_catalog.jsonb_array_elements(doc -> 'circuit_rounds')
    ), cardio AS (
      SELECT value AS obj FROM pg_catalog.jsonb_array_elements(doc -> 'cardio_entries')
    ), entity_keys AS (
      SELECT obj -> 'key' AS key FROM exercises
      UNION ALL SELECT obj -> 'key' FROM rounds
      UNION ALL SELECT obj -> 'key' FROM cardio
      UNION ALL SELECT s.value -> 'key' FROM exercises CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(obj -> 'sets') AS s(value)
      UNION ALL SELECT i.value -> 'key' FROM cardio CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(obj -> 'intervals') AS i(value)
    ), exercise_groups AS (
      SELECT obj -> 'group_key' AS key, obj ->> 'group_type' AS kind,
        count(*) AS member_count, max(pos) - min(pos) + 1 AS span
      FROM exercises WHERE obj -> 'group_type' <> 'null'::jsonb GROUP BY 1, 2
    )
    SELECT 1 FROM entity_keys GROUP BY key HAVING count(*) > 1 OR NOT workout_template_internal.nonblank(key)
    UNION ALL SELECT 1 FROM exercise_groups GROUP BY key HAVING count(*) > 1
    UNION ALL SELECT 1 FROM exercise_groups AS g WHERE g.span <> g.member_count OR
      (g.kind <> 'circuit' AND (g.member_count <> 2 OR EXISTS (SELECT 1 FROM entity_keys AS k WHERE k.key = g.key)))
    UNION ALL SELECT 1 FROM exercises AS e LEFT JOIN rounds AS r ON r.obj -> 'key' = e.obj -> 'circuit_key'
      WHERE e.obj ->> 'group_type' = 'circuit' AND (r.obj IS NULL OR r.obj -> 'round_number' IS DISTINCT FROM e.obj -> 'round_number')
    UNION ALL SELECT 1 FROM rounds AS r WHERE NOT EXISTS (SELECT 1 FROM exercise_groups AS g WHERE g.kind = 'circuit' AND g.key = r.obj -> 'key')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template keys or relationships';
  END IF;
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA workout_template_internal FROM PUBLIC, anon, authenticated, service_role;

-- p_document is {name, description?, content} for create/update, SQL NULL for delete.
-- Remote revision 0 and a null predecessor represent an absent template.
CREATE FUNCTION public.apply_workout_template_mutation_v1(
  p_expected_owner uuid, p_mutation_id uuid, p_template_id uuid, p_operation text,
  p_expected_server_revision bigint, p_expected_predecessor_id uuid, p_revision_id uuid, p_document jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_owner uuid := auth.uid();
  v_hash bytea;
  v_receipt public.workout_template_mutation_receipts%ROWTYPE;
  v_current public.workout_templates%ROWTYPE;
  v_now timestamptz;
  v_content jsonb;
  v_name text;
  v_description text;
  v_replayed boolean;
BEGIN
  IF v_owner IS NULL OR v_owner IS DISTINCT FROM p_expected_owner OR auth.jwt() ->> 'is_anonymous' = 'true' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'template account mismatch';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '0A000', MESSAGE = 'template mutations require READ COMMITTED';
  END IF;
  IF p_mutation_id IS NULL OR p_template_id IS NULL OR p_revision_id IS NULL
    OR p_operation IS NULL OR p_operation NOT IN ('create', 'update', 'delete')
    OR p_expected_server_revision IS NULL OR p_expected_server_revision NOT BETWEEN 0 AND 9007199254740991
    OR p_mutation_id = p_template_id OR p_revision_id IN (p_mutation_id, p_template_id, p_expected_predecessor_id)
    OR (p_operation = 'create' AND (p_expected_server_revision <> 0 OR p_expected_predecessor_id IS NOT NULL))
    OR (p_operation <> 'create' AND (p_expected_server_revision = 0 OR p_expected_predecessor_id IS NULL))
    OR (p_operation = 'delete' AND p_document IS NOT NULL)
    OR (p_operation <> 'delete' AND p_document IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template mutation arguments';
  END IF;
  BEGIN
    IF pg_catalog.octet_length(p_document::text) > 1179648 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'template mutation document too large';
    END IF;
    -- Freeze v1's JSONB-to-text framing. The sender must replay the same
    -- document as well as the same remote preconditions and identities.
    v_hash := pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
      1, v_owner, p_mutation_id, p_template_id, p_operation, p_expected_server_revision,
      p_expected_predecessor_id, p_revision_id, p_document)::text, 'UTF8'));
  EXCEPTION WHEN SQLSTATE '54001' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'template mutation document nesting is too deep';
  END;

  -- One transaction lock per owner covers both absent templates and mutation IDs
  -- reused across templates. Hash collisions only cause extra serialization.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('workout-template-v1:' || v_owner::text, 0));
  SELECT * INTO v_receipt FROM public.workout_template_mutation_receipts AS r
    WHERE r.owner_id = v_owner AND r.mutation_id = p_mutation_id;
  v_replayed := FOUND;
  IF v_replayed THEN
    IF v_receipt.fingerprint_version <> 1 OR v_receipt.request_fingerprint IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'template mutation ID reused with different input';
    END IF;
  ELSE
    IF p_operation <> 'delete' THEN
      PERFORM workout_template_internal.check_object(p_document, ARRAY['name','content'], ARRAY['description']);
      IF NOT workout_template_internal.nonblank(p_document -> 'name') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid template name';
      END IF;
      PERFORM workout_template_internal.check_values(p_document, ARRAY['description'], ARRAY[]::text[], ARRAY[]::text[]);
      v_name := workout_template_internal.trim_js(p_document ->> 'name');
      v_description := p_document ->> 'description';
      v_content := p_document -> 'content';
      IF pg_catalog.octet_length(v_name) > 512 OR pg_catalog.octet_length(v_description) > 16384
        OR pg_catalog.octet_length(v_content::text) > 1048576 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'template metadata or payload too large';
      END IF;
      PERFORM workout_template_internal.validate_v1(v_content);
    END IF;

    SELECT * INTO v_current FROM public.workout_templates AS t
      WHERE t.owner_id = v_owner AND t.template_id = p_template_id FOR UPDATE;
    IF p_operation = 'create' THEN
      IF FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'template revision conflict';
      END IF;
    ELSIF NOT FOUND OR v_current.deleted_at IS NOT NULL
      OR v_current.server_revision IS DISTINCT FROM p_expected_server_revision
      OR v_current.accepted_revision_id IS DISTINCT FROM p_expected_predecessor_id THEN
      RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'template revision conflict';
    END IF;
    IF p_expected_server_revision = 9007199254740991 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'template revision limit reached';
    END IF;
    IF EXISTS (SELECT 1 FROM public.workout_template_mutation_receipts AS r
      WHERE r.owner_id = v_owner AND r.accepted_revision_id = p_revision_id) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'template revision identity already accepted';
    END IF;

    v_now := pg_catalog.clock_timestamp();
    IF p_operation = 'create' THEN
      INSERT INTO public.workout_templates (owner_id, template_id, name, description, workout_type,
        payload_version, content, server_revision, accepted_revision_id, created_at, updated_at)
      VALUES (v_owner, p_template_id, v_name, v_description, v_content ->> 'workoutType',
        1, v_content, 1, p_revision_id, v_now, v_now);
    ELSIF p_operation = 'update' THEN
      UPDATE public.workout_templates SET name = v_name, description = v_description,
        workout_type = v_content ->> 'workoutType', payload_version = 1, content = v_content,
        server_revision = p_expected_server_revision + 1, accepted_revision_id = p_revision_id, updated_at = v_now
      WHERE owner_id = v_owner AND template_id = p_template_id;
    ELSE
      UPDATE public.workout_templates SET server_revision = p_expected_server_revision + 1,
        accepted_revision_id = p_revision_id, updated_at = v_now, deleted_at = v_now
      WHERE owner_id = v_owner AND template_id = p_template_id;
    END IF;

    INSERT INTO public.workout_template_mutation_receipts (owner_id, mutation_id, template_id,
      operation, fingerprint_version, request_fingerprint, accepted_revision_id, server_revision, accepted_at)
    VALUES (v_owner, p_mutation_id, p_template_id, p_operation, 1, v_hash,
      p_revision_id, p_expected_server_revision + 1, v_now) RETURNING * INTO v_receipt;
  END IF;

  RETURN pg_catalog.jsonb_build_object('version', 1, 'owner_id', v_receipt.owner_id, 'mutation_id', v_receipt.mutation_id,
    'template_id', v_receipt.template_id, 'operation', v_receipt.operation, 'accepted_revision_id', v_receipt.accepted_revision_id,
    'server_revision', v_receipt.server_revision, 'accepted_at', v_receipt.accepted_at, 'replayed', v_replayed);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_workout_template_mutation_v1(uuid, uuid, uuid, text, bigint, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_workout_template_mutation_v1(uuid, uuid, uuid, text, bigint, uuid, uuid, jsonb)
  TO authenticated;

-- Abort if custom inherited defaults defeat isolation for the API roles.
DO $$
DECLARE
  rpc regprocedure := 'public.apply_workout_template_mutation_v1(uuid,uuid,uuid,text,bigint,uuid,uuid,jsonb)'::regprocedure;
  client_role text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    -- MAINTAIN was introduced in PostgreSQL 17.
    IF pg_catalog.current_setting('server_version_num')::integer >= 170000 THEN
      IF pg_catalog.has_table_privilege(client_role, 'public.workout_templates', 'MAINTAIN')
        OR pg_catalog.has_table_privilege(client_role, 'public.workout_template_mutation_receipts', 'MAINTAIN') THEN
        RAISE EXCEPTION 'Unexpected template MAINTAIN privilege for role %', client_role;
      END IF;
    END IF;
    IF pg_catalog.has_table_privilege(client_role, 'public.workout_templates', 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES')
      OR pg_catalog.has_any_column_privilege(client_role, 'public.workout_templates', 'INSERT, UPDATE, REFERENCES')
      OR pg_catalog.has_table_privilege(client_role, 'public.workout_template_mutation_receipts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES')
      OR pg_catalog.has_any_column_privilege(client_role, 'public.workout_template_mutation_receipts', 'SELECT, INSERT, UPDATE, REFERENCES')
      OR pg_catalog.has_schema_privilege(client_role, 'workout_template_internal', 'USAGE, CREATE')
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc AS p
        WHERE p.pronamespace = 'workout_template_internal'::regnamespace
          AND pg_catalog.has_function_privilege(client_role, p.oid, 'EXECUTE'))
      OR (client_role <> 'authenticated' AND (
        pg_catalog.has_any_column_privilege(client_role, 'public.workout_templates', 'SELECT')
        OR pg_catalog.has_function_privilege(client_role, rpc::oid, 'EXECUTE'))) THEN
      RAISE EXCEPTION 'Unexpected template API privileges for role %', client_role;
    END IF;
  END LOOP;
  IF NOT pg_catalog.has_table_privilege('authenticated', 'public.workout_templates', 'SELECT')
    OR NOT pg_catalog.has_function_privilege('authenticated', rpc::oid, 'EXECUTE')
    OR NOT pg_catalog.has_schema_privilege('authenticated', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'Required template API privileges are missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated' AND (rolbypassrls OR rolsuper)) THEN
    RAISE EXCEPTION 'The authenticated role must be subject to template RLS';
  END IF;
END;
$$;

COMMIT;
