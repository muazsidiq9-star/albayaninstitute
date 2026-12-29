-- Secure student assessment question delivery.
-- Browser clients must never read the questions table directly because it
-- contains correct_answer. This RPC returns only fields required by the exam UI.

create or replace function public.get_student_assessment_questions(
  p_token text,
  p_assessment_id uuid
)
returns table (
  id uuid,
  assessment_id uuid,
  question_text text,
  question_type text,
  options jsonb,
  marks integer,
  question_order integer,
  semester text
)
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
  v_is_assessment_override boolean := false;
  v_has_course_override boolean := false;
  v_is_registered boolean := false;
  v_has_paid boolean := false;
  v_attempt_started timestamptz;
  v_attempt_finalized timestamptz;
  v_attempt_duration integer;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200
     or p_assessment_id is null then
    return;
  end if;

  select s.matric_number, lower(btrim(coalesce(s.status, ''))),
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
    return;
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
    and a.start_time <= now()
    and a.end_time >= now();

  if not found then
    return;
  end if;

  select exists (
    select 1 from public.assessment_access_overrides o
    where o.assessment_id = p_assessment_id
      and o.matric_number = v_matric
  ) into v_is_assessment_override;

  select exists (
    select 1 from public.course_access_overrides o
    where o.course_id = v_course_id
      and o.matric_number = v_matric
  ) into v_has_course_override;

  -- Restricted assessments are available only to students explicitly listed.
  if v_access_mode = 'restricted' then
    if not v_is_assessment_override then
      return;
    end if;
  else
    -- A course override is the administrator-granted carryover exception.
    if v_course_id is not null and not v_has_course_override then
      if v_assessment_level <> '' and v_assessment_level <> v_level then
        return;
      end if;

      -- Keep the existing exam rule: a blank assessment batch is open to all.
      if v_assessment_batch <> '' and v_batch <> ''
         and v_assessment_batch <> v_batch then
        return;
      end if;

      select exists (
        select 1 from public.course_registrations cr
        where cr.matric_number = v_matric
          and cr.course_id = v_course_id
      ) into v_is_registered;

      if not v_is_registered then
        return;
      end if;
    end if;
  end if;

  -- Assessment-specific listing grants a payment exception. A course-level
  -- override also grants the existing carryover/payment exception.
  if not v_is_assessment_override and not v_has_course_override then
    -- Recheck outstanding billing rows at question-delivery time as well as
    -- when the attempt is created. This prevents a previously created attempt
    -- from bypassing a newly recorded unpaid fee.
    if exists (
      select 1 from public.student_fee_status sf
      where sf.matric_number = v_matric
        and lower(btrim(coalesce(sf.status, ''))) = 'unpaid'
        and coalesce(sf.deleted, false) = false
    ) then
      return;
    end if;

    select exists (
      select 1
      from public.payments p
      where p.matric_number = v_matric
        and p.month = to_char(now() at time zone 'Africa/Lagos', 'FMMonth YYYY')
        and lower(btrim(coalesce(p.status, ''))) = 'paid'
        and coalesce(p.deleted, false) = false
    ) into v_has_paid;

    if not v_has_paid then
      return;
    end if;
  end if;

  -- Questions are available only after the server has created an attempt.
  -- This prevents a student from previewing the paper before the official timer.
  select ea.started_at, ea.finalized_at, a.duration_minutes
    into v_attempt_started, v_attempt_finalized, v_attempt_duration
  from public.exam_attempts ea
  join public.assessments a on a.id = ea.assessment_id
  where ea.matric_number = v_matric
    and ea.assessment_id = p_assessment_id
  limit 1;

  if not found or v_attempt_started is null or v_attempt_finalized is not null
     or now() > v_attempt_started + make_interval(mins => coalesce(v_attempt_duration, 0)) then
    return;
  end if;

  if exists (
    select 1 from public.student_answers sa
    where sa.matric_number = v_matric
      and sa.assessment_id = p_assessment_id
      and sa.is_final is true
      and coalesce(sa.deleted, false) = false
  ) then
    return;
  end if;

  return query
  select q.id, q.assessment_id, q.question_text, q.question_type,
         q.options, q.marks, q.question_order, q.semester
  from public.questions q
  where q.assessment_id = p_assessment_id
    and coalesce(q.deleted, false) = false
  order by q.question_order asc;
end;
$function$;

revoke all on function public.get_student_assessment_questions(text, uuid)
  from public, anon, authenticated;
grant execute on function public.get_student_assessment_questions(text, uuid)
  to anon, authenticated;

-- Remove the public question-read path. Authenticated staff policies remain
-- in place for question authoring and administration.
drop policy if exists "students read questions" on public.questions;
