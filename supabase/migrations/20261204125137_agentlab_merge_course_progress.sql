-- Older tabs still send whole snapshots. Updated tabs send only local changes.
CREATE OR REPLACE FUNCTION public.agentlab_merge_course_progress()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  patch jsonb := NEW.progress->'__agentlab_delta_v1';
  prior jsonb := CASE WHEN jsonb_typeof(OLD.progress) = 'object' THEN OLD.progress ELSE '{}'::jsonb END;
  existing_values jsonb;
  incoming_values jsonb;
  removed_values jsonb;
  combined jsonb;
  field text;
BEGIN
  IF jsonb_typeof(patch) = 'object' THEN
    NEW.progress := prior;
    IF jsonb_typeof(patch->'set') = 'object' THEN
      NEW.progress := NEW.progress || (patch->'set' - ARRAY['__agentlab_delta_v1','answers','completed','pythonDone','sqlDone','apiDone','agentDone','crewDone']);
    END IF;
    IF jsonb_typeof(patch->'answers') = 'object' THEN
      existing_values := CASE WHEN jsonb_typeof(prior->'answers') = 'object' THEN prior->'answers' ELSE '{}'::jsonb END;
      SELECT COALESCE(jsonb_object_agg(key,val), '{}'::jsonb) INTO combined
      FROM jsonb_each(existing_values || (patch->'answers')) AS response(key,val)
      WHERE val <> 'null'::jsonb;
      NEW.progress := jsonb_set(NEW.progress, '{answers}', combined);
    END IF;
  ELSE
    NEW.progress := prior || CASE WHEN jsonb_typeof(NEW.progress) = 'object'
      THEN NEW.progress - '__agentlab_delta_v1' ELSE '{}'::jsonb END;
  END IF;

  FOREACH field IN ARRAY ARRAY['completed','pythonDone','sqlDone','apiDone','agentDone','crewDone'] LOOP
    existing_values := CASE WHEN jsonb_typeof(prior->field) = 'array' THEN prior->field ELSE '[]'::jsonb END;
    incoming_values := CASE WHEN jsonb_typeof(patch) = 'object' THEN patch->'add'->field ELSE NEW.progress->field END;
    removed_values := patch->'remove'->field;
    incoming_values := CASE WHEN jsonb_typeof(incoming_values) = 'array' THEN incoming_values ELSE '[]'::jsonb END;
    removed_values := CASE WHEN jsonb_typeof(removed_values) = 'array' THEN removed_values ELSE '[]'::jsonb END;
    SELECT COALESCE(jsonb_agg(v ORDER BY first_seen), '[]'::jsonb) INTO combined
    FROM (
      SELECT value AS v, min(ord) AS first_seen
      FROM jsonb_array_elements(existing_values || incoming_values) WITH ORDINALITY AS lessons(value,ord)
      WHERE jsonb_typeof(value) IN ('number','string') AND NOT removed_values @> jsonb_build_array(value)
      GROUP BY value
    ) AS unique_lessons;
    NEW.progress := jsonb_set(NEW.progress, ARRAY[field], combined);
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.agentlab_merge_course_progress() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER agentlab_merge_course_progress
BEFORE UPDATE OF progress ON public.course_progress
FOR EACH ROW EXECUTE FUNCTION public.agentlab_merge_course_progress();

CREATE OR REPLACE FUNCTION public.agentlab_save_course_delta(p_delta jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  owner_id uuid := auth.uid();
  saved jsonb;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Login necessário' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_delta) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Alterações inválidas' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.course_progress(user_id) VALUES(owner_id)
  ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.course_progress
    SET progress = jsonb_build_object('__agentlab_delta_v1', p_delta), updated_at = now()
    WHERE user_id = owner_id
    RETURNING progress INTO STRICT saved;
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.agentlab_save_course_delta(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agentlab_save_course_delta(jsonb) TO authenticated;
