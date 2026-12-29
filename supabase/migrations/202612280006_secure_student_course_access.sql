-- Secure student course registration and per-student access lookups.

create or replace function public.get_student_course_access_data(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_registered uuid[];
  v_course_overrides uuid[];
  v_assessment_overrides uuid[];
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200 then
    return null;
  end if;

  select s.matric_number, s.level_arabic, s.batch
    into v_student
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and lower(btrim(coalesce(s.status, ''))) = 'active'
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_student.matric_number is null then
    return null;
  end if;

  select coalesce(array_agg(cr.course_id), array[]::uuid[])
    into v_registered
  from public.course_registrations cr
  where cr.matric_number = v_student.matric_number;

  select coalesce(array_agg(o.course_id), array[]::uuid[])
    into v_course_overrides
  from public.course_access_overrides o
  where o.matric_number = v_student.matric_number;

  select coalesce(array_agg(o.assessment_id), array[]::uuid[])
    into v_assessment_overrides
  from public.assessment_access_overrides o
  where o.matric_number = v_student.matric_number;

  return jsonb_build_object(
    'student', jsonb_build_object(
      'matric_number', v_student.matric_number,
      'level_arabic', v_student.level_arabic,
      'batch', v_student.batch
    ),
    'registered_course_ids', to_jsonb(v_registered),
    'course_override_ids', to_jsonb(v_course_overrides),
    'assessment_override_ids', to_jsonb(v_assessment_overrides)
  );
end;
$function$;

revoke all on function public.get_student_course_access_data(text)
  from public, anon, authenticated;
grant execute on function public.get_student_course_access_data(text)
  to anon, authenticated;

create or replace function public.get_student_registered_courses(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_rows jsonb;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200 then
    return '[]'::jsonb;
  end if;

  select s.matric_number into v_matric
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and lower(btrim(coalesce(s.status, ''))) = 'active'
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_matric is null then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', cr.id,
    'level', cr.level,
    'batch', cr.batch,
    'course_id', c.id,
    'course_name', c.course_name,
    'levels', coalesce((
      select jsonb_agg(cl.level order by cl.level)
      from public.course_levels cl
      where cl.course_id = c.id
    ), '[]'::jsonb)
  ) order by c.course_name), '[]'::jsonb)
  into v_rows
  from public.course_registrations cr
  join public.courses c on c.id = cr.course_id
  where cr.matric_number = v_matric
    and coalesce(c.deleted, false) = false;

  return coalesce(v_rows, '[]'::jsonb);
end;
$function$;

revoke all on function public.get_student_registered_courses(text)
  from public, anon, authenticated;
grant execute on function public.get_student_registered_courses(text)
  to anon, authenticated;

create or replace function public.register_student_course(
  p_token text,
  p_course_id uuid,
  p_section_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_level text;
  v_batch text;
  v_override boolean := false;
  v_has_sections boolean := false;
  v_section_ok boolean := false;
  v_registration_id uuid;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200
     or p_course_id is null then
    raise exception 'A valid student session and course are required.';
  end if;

  select s.matric_number, s.level_arabic, coalesce(s.batch, '')
    into v_matric, v_level, v_batch
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and lower(btrim(coalesce(s.status, ''))) = 'active'
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_matric is null then
    raise exception 'Your session is invalid or your account is not active.';
  end if;

  if public.registration_is_locked() then
    raise exception 'Registration is currently closed.';
  end if;

  if not exists (
    select 1 from public.courses c
    where c.id = p_course_id
      and coalesce(c.deleted, false) = false
  ) then
    raise exception 'This course is no longer available.';
  end if;

  select exists (
    select 1 from public.course_access_overrides o
    where o.matric_number = v_matric and o.course_id = p_course_id
  ) into v_override;

  if not v_override and not exists (
    select 1 from public.course_levels cl
    where cl.course_id = p_course_id
      and lower(btrim(cl.level)) = lower(btrim(v_level))
  ) then
    raise exception 'This course is not assigned to your current level.';
  end if;

  select exists (
    select 1 from public.course_sections cs
    where cs.course_id = p_course_id
  ) into v_has_sections;

  if v_has_sections then
    if p_section_id is null then
      raise exception 'Please select an available class section.';
    end if;

    select exists (
      select 1 from public.course_sections cs
      where cs.id = p_section_id
        and cs.course_id = p_course_id
        and (
          v_override
          or cs.batch is null
          or btrim(cs.batch) = ''
          or lower(btrim(cs.batch)) = lower(btrim(v_batch))
        )
    ) into v_section_ok;

    if not v_section_ok then
      raise exception 'The selected section is not available for your batch.';
    end if;
  elsif p_section_id is not null then
    raise exception 'The selected section does not belong to this course.';
  end if;

  insert into public.course_registrations (
    matric_number, course_id, level, batch, section_id
  )
  values (
    v_matric, p_course_id, v_level, nullif(v_batch, ''), p_section_id
  )
  returning id into v_registration_id;

  return v_registration_id;
exception
  when unique_violation then
    raise exception 'You are already registered for this course.';
end;
$function$;

revoke all on function public.register_student_course(text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.register_student_course(text, uuid, uuid)
  to anon, authenticated;

create or replace function public.unregister_student_course(
  p_token text,
  p_registration_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_deleted integer;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200
     or p_registration_id is null then
    return false;
  end if;

  select s.matric_number into v_matric
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and lower(btrim(coalesce(s.status, ''))) = 'active'
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_matric is null then
    return false;
  end if;

  delete from public.course_registrations cr
  where cr.id = p_registration_id
    and cr.matric_number = v_matric;

  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$function$;

revoke all on function public.unregister_student_course(text, uuid)
  from public, anon, authenticated;
grant execute on function public.unregister_student_course(text, uuid)
  to anon, authenticated;

-- Course-level metadata is public, but it still needs RLS enabled because
-- the table is exposed through the Data API. Preserve read-only public access.
alter table public.course_levels enable row level security;
drop policy if exists course_levels_read_public on public.course_levels;
create policy course_levels_read_public
  on public.course_levels
  for select to anon, authenticated
  using (true);

-- Replace permissive student-facing table policies with authenticated staff
-- policies. Student clients use the token-bound RPCs above.
drop policy if exists allow_all_course_registrations on public.course_registrations;
drop policy if exists course_reg_insert_public on public.course_registrations;
drop policy if exists course_reg_select_public on public.course_registrations;

create policy course_reg_select_staff
  on public.course_registrations
  for select to authenticated
  using (
    public.is_admin()
    or public.get_my_role() in ('teacher', 'registrar', 'h_o_d')
  );

create policy course_reg_insert_staff
  on public.course_registrations
  for insert to authenticated
  with check (
    public.is_admin()
    or public.get_my_role() in ('registrar', 'h_o_d')
  );

-- Existing admin-only delete and registrar/HOD update policies are retained.
revoke all on table public.course_registrations from anon;

-- Student-specific override rows must not be enumerable by anonymous clients.
drop policy if exists course_access_overrides_select_public on public.course_access_overrides;
drop policy if exists assessment_access_overrides_select_public on public.assessment_access_overrides;

create policy course_access_overrides_select_staff
  on public.course_access_overrides
  for select to authenticated
  using (public.is_admin() or public.get_my_role() in ('registrar', 'h_o_d'));

create policy assessment_access_overrides_select_staff
  on public.assessment_access_overrides
  for select to authenticated
  using (public.is_admin() or public.get_my_role() in ('registrar', 'h_o_d'));

revoke select on table public.course_access_overrides from anon;
revoke select on table public.assessment_access_overrides from anon;
