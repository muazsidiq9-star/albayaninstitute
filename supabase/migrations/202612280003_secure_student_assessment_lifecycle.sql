-- Token-bound assessment lifecycle operations for custom student sessions.
-- All student identity is derived from the opaque session token, never from
-- a matric number supplied by the browser.

create or replace function public._student_assessment_matric(
  p_token text,
  p_assessment_id uuid,
  p_require_open_window boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_status text;
  v_level text;
  v_batch text;
  v_course_id uuid;
  v_assessment_level text;
  v_assessment_batch text;
  v_access_mode text;
  v_assessment_override boolean := false;
  v_course_override boolean := false;
  v_registered boolean := false;
  v_paid boolean := false;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200
     or p_assessment_id is null then
    return null;
  end if;

  select s.matric_number,
         lower(btrim(coalesce(s.status, ''))),
         lower(btrim(coalesce(s.level_arabic, ''))),
         lower(btrim(coalesce(s.batch, '')))
    into v_matric, v_status, v_level, v_batch
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_matric is null or v_status <> 'active' then
    return null;
  end if;

  select a.course_id,
         lower(btrim(coalesce(a.level_arabic, ''))),
         lower(btrim(coalesce(a.batch, ''))),
         coalesce(a.access_mode, 'open')
    into v_course_id, v_assessment_level, v_assessment_batch, v_access_mode
  from public.assessments a
  where a.id = p_assessment_id
    and a.is_active is true
    and a.status = 'active'
    and coalesce(a.deleted, false) = false
    and (not p_require_open_window or (a.start_time <= now() and a.end_time >= now()));

  if not found then
    return null;
  end if;

  select exists (
    select 1 from public.assessment_access_overrides o
    where o.assessment_id = p_assessment_id
      and o.matric_number = v_matric
  ) into v_assessment_override;

  select exists (
    select 1 from public.course_access_overrides o
    where o.course_id = v_course_id
      and o.matric_number = v_matric
  ) into v_course_override;

  if v_access_mode = 'restricted' then
    if not v_assessment_override then
      return null;
    end if;
  elsif v_course_id is not null and not v_course_override then
    if v_assessment_level <> '' and v_assessment_level <> v_level then
      return null;
    end if;

    if v_assessment_batch <> '' and v_batch <> ''
       and v_assessment_batch <> v_batch then
      return null;
    end if;

    select exists (
      select 1 from public.course_registrations cr
      where cr.matric_number = v_matric
        and cr.course_id = v_course_id
    ) into v_registered;

    if not v_registered then
      return null;
    end if;
  end if;

  if not v_assessment_override and not v_course_override then
    -- Match the institute's outstanding-fee rule on the server. A student
    -- must have no unpaid, non-deleted billing rows before CBT access is
    -- granted, even when the current month's payment is marked as paid.
    if exists (
      select 1 from public.student_fee_status sf
      where sf.matric_number = v_matric
        and lower(btrim(coalesce(sf.status, ''))) = 'unpaid'
        and coalesce(sf.deleted, false) = false
    ) then
      return null;
    end if;

    select exists (
      select 1 from public.payments p
      where p.matric_number = v_matric
        and p.month = to_char(now() at time zone 'Africa/Lagos', 'FMMonth YYYY')
        and lower(btrim(coalesce(p.status, ''))) = 'paid'
        and coalesce(p.deleted, false) = false
    ) into v_paid;

    if not v_paid then
      return null;
    end if;
  end if;

  return v_matric;
end;
$function$;

revoke all on function public._student_assessment_matric(text, uuid, boolean)
  from public, anon, authenticated;

create or replace function public.get_student_assessment_attempt(
  p_token text,
  p_assessment_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_started timestamptz;
  v_finalized timestamptz;
  v_duration integer;
  v_answers jsonb;
  v_has_final_answers boolean := false;
begin
  v_matric := public._student_assessment_matric(p_token, p_assessment_id, true);
  if v_matric is null then
    return null;
  end if;

  select a.duration_minutes into v_duration
  from public.assessments a
  where a.id = p_assessment_id;

  insert into public.exam_attempts (matric_number, assessment_id)
  values (v_matric, p_assessment_id)
  on conflict (matric_number, assessment_id) do nothing;

  select ea.started_at, ea.finalized_at
    into v_started, v_finalized
  from public.exam_attempts ea
  where ea.matric_number = v_matric
    and ea.assessment_id = p_assessment_id;

  select exists (
    select 1 from public.student_answers sa
    where sa.matric_number = v_matric
      and sa.assessment_id = p_assessment_id
      and sa.is_final is true
      and coalesce(sa.deleted, false) = false
  ) into v_has_final_answers;

  select coalesce(
    jsonb_object_agg(sa.question_id::text, sa.answer_text),
    '{}'::jsonb
  )
  into v_answers
  from public.student_answers sa
  where sa.matric_number = v_matric
    and sa.assessment_id = p_assessment_id
    and coalesce(sa.deleted, false) = false;

  return jsonb_build_object(
    'started_at', v_started,
    'finalized_at', coalesce(v_finalized, case when v_has_final_answers then now() else null end),
    'duration_minutes', v_duration,
    'answers', coalesce(v_answers, '{}'::jsonb)
  );
end;
$function$;

revoke all on function public.get_student_assessment_attempt(text, uuid)
  from public, anon, authenticated;
grant execute on function public.get_student_assessment_attempt(text, uuid)
  to anon, authenticated;

create or replace function public.save_student_assessment_answer(
  p_token text,
  p_assessment_id uuid,
  p_question_id uuid,
  p_answer_text text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_started timestamptz;
  v_duration integer;
begin
  v_matric := public._student_assessment_matric(p_token, p_assessment_id, true);
  if v_matric is null or p_question_id is null
     or length(coalesce(p_answer_text, '')) > 12000 then
    return false;
  end if;

  select ea.started_at, a.duration_minutes
    into v_started, v_duration
  from public.exam_attempts ea
  join public.assessments a on a.id = ea.assessment_id
  where ea.matric_number = v_matric
    and ea.assessment_id = p_assessment_id
    and ea.finalized_at is null
  for update of ea;

  if v_started is null
     or now() > v_started + make_interval(mins => coalesce(v_duration, 0)) then
    return false;
  end if;

  -- Legacy or partially finalized attempts must not be reopened by an answer
  -- save, even if their exam_attempts.finalized_at value is unexpectedly null.
  if exists (
    select 1 from public.student_answers sa
    where sa.matric_number = v_matric
      and sa.assessment_id = p_assessment_id
      and sa.is_final is true
      and coalesce(sa.deleted, false) = false
  ) then
    return false;
  end if;

  if not exists (
    select 1 from public.questions q
    where q.id = p_question_id
      and q.assessment_id = p_assessment_id
      and coalesce(q.deleted, false) = false
  ) then
    return false;
  end if;

  insert into public.student_answers (
    matric_number, assessment_id, question_id, answer_text,
    is_final, deleted, updated_at
  )
  values (
    v_matric, p_assessment_id, p_question_id, p_answer_text,
    false, false, now()
  )
  on conflict (matric_number, assessment_id, question_id)
  do update set
    answer_text = excluded.answer_text,
    is_final = false,
    deleted = false,
    updated_at = now();

  return true;
end;
$function$;

revoke all on function public.save_student_assessment_answer(text, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.save_student_assessment_answer(text, uuid, uuid, text)
  to anon, authenticated;

create or replace function public.finalize_student_assessment(
  p_token text,
  p_assessment_id uuid,
  p_reason text default 'manual'
)
returns numeric
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_score numeric;
  v_reason text;
begin
  v_matric := public._student_assessment_matric(p_token, p_assessment_id, false);
  if v_matric is null then
    raise exception 'Your account is not currently eligible to submit this assessment.';
  end if;

  if not exists (
    select 1 from public.exam_attempts ea
    where ea.matric_number = v_matric
      and ea.assessment_id = p_assessment_id
  ) then
    raise exception 'No active assessment attempt was found.';
  end if;

  v_reason := case
    when p_reason in ('manual', 'timeout', 'auto') then p_reason
    else 'manual'
  end;

  v_score := public.finalize_and_grade_assessment(
    v_matric, p_assessment_id, v_reason
  );

  return v_score;
end;
$function$;

revoke all on function public.finalize_student_assessment(text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.finalize_student_assessment(text, uuid, text)
  to anon, authenticated;

-- The old finalizer trusted a caller-supplied matric number. Keep it callable
-- only by trusted server-side roles; the student-facing wrapper above derives
-- identity from the verified session token.
revoke all on function public.finalize_and_grade_assessment(text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.finalize_and_grade_assessment(text, uuid, text)
  to service_role;
