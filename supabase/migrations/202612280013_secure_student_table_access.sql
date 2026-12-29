-- The students table contains password and sensitive profile fields.
-- Student-facing clients use token-bound RPCs. Authenticated staff reads are
-- limited by role, assigned course sections, and column-level privileges.

drop policy if exists students_select_login on public.students;
drop policy if exists students_update_public on public.students;
drop policy if exists students_insert_public on public.students;

-- Teachers and admissions officers should only see students attached to
-- course sections assigned to their own authenticated staff account.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.teacher_can_view_section(p_section_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.course_sections cs
    where cs.id = p_section_id
      and cs.instructor_id = auth.uid()
  );
$function$;

create or replace function private.teacher_can_view_student(p_matric text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.course_registrations cr
    join public.course_sections cs on cs.id = cr.section_id
    where cr.matric_number = p_matric
      and cs.instructor_id = auth.uid()
  );
$function$;

create or replace function private.teacher_can_manage_grade(
  p_matric text,
  p_course text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.course_registrations cr
    join public.course_sections cs
      on cs.id = cr.section_id
     and cs.course_id = cr.course_id
    join public.courses c on c.id = cs.course_id
    where cr.matric_number = p_matric
      and lower(btrim(c.course_name)) = lower(btrim(p_course))
      and cs.instructor_id = auth.uid()
  );
$function$;

revoke all on function private.teacher_can_view_section(uuid) from public, anon;
revoke all on function private.teacher_can_view_student(text) from public, anon;
revoke all on function private.teacher_can_manage_grade(text, text) from public, anon;
grant execute on function private.teacher_can_view_section(uuid) to authenticated;
grant execute on function private.teacher_can_view_student(text) to authenticated;
grant execute on function private.teacher_can_manage_grade(text, text) to authenticated;

create index if not exists idx_course_sections_instructor_id
  on public.course_sections (instructor_id);

-- Teachers may read only registrations belonging to their own sections.
-- Registrar, HOD and directors retain their existing wider management access.
drop policy if exists course_reg_select_staff on public.course_registrations;
create policy course_reg_select_staff
  on public.course_registrations
  for select to authenticated
  using (
    public.is_admin()
    or public.get_my_role() in ('registrar', 'h_o_d')
    or (
      public.get_my_role() in ('teacher', 'admissions_officer')
      and private.teacher_can_view_section(section_id)
    )
  );

create policy students_select_staff
  on public.students
  for select to authenticated
  using (
    public.is_admin()
    or public.get_my_role() in ('registrar', 'h_o_d', 'bursar')
    or (
      public.get_my_role() in ('teacher', 'admissions_officer')
      and private.teacher_can_view_student(matric_number)
    )
  );

-- Teachers may read or modify grades only for students registered in the
-- course sections assigned to their own authenticated staff account.
drop policy if exists grades_select_staff on public.grades;
create policy grades_select_staff
  on public.grades
  for select to authenticated
  using (
    public.is_admin()
    or public.get_my_role() in ('h_o_d', 'registrar', 'bursar')
    or (
      public.get_my_role() in ('teacher', 'admissions_officer')
      and private.teacher_can_manage_grade(matric_number, course)
    )
  );

drop policy if exists grades_insert_teacher_hod on public.grades;
create policy grades_insert_teacher_hod
  on public.grades
  for insert to authenticated
  with check (
    public.is_admin()
    or public.get_my_role() = 'h_o_d'
    or (
      public.get_my_role() = 'teacher'
      and private.teacher_can_manage_grade(matric_number, course)
    )
  );

drop policy if exists grades_update_teacher_hod on public.grades;
create policy grades_update_teacher_hod
  on public.grades
  for update to authenticated
  using (
    public.is_admin()
    or public.get_my_role() = 'h_o_d'
    or (
      public.get_my_role() = 'teacher'
      and private.teacher_can_manage_grade(matric_number, course)
    )
  )
  with check (
    public.is_admin()
    or public.get_my_role() = 'h_o_d'
    or (
      public.get_my_role() = 'teacher'
      and private.teacher_can_manage_grade(matric_number, course)
    )
  );

-- Remove broad table privileges, including TRUNCATE and TRIGGER, from
-- public roles. Staff writes are re-granted explicitly and remain subject to
-- the existing role-specific RLS policies.
revoke all privileges on table public.students from public, anon, authenticated;
grant delete on table public.students to authenticated;

-- Grant authenticated staff column-level SELECT on every student field except
-- password. RLS above still decides which staff roles may see student rows.
do $block$
declare
  v_column record;
begin
  for v_column in
    select column_name
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'students'
  loop
    execute format(
      'revoke all privileges (%I) on table public.students from public, anon, authenticated',
      v_column.column_name
    );

    if v_column.column_name <> 'password' then
      execute format(
        'grant select (%1$I), insert (%1$I), update (%1$I) on table public.students to authenticated',
        v_column.column_name
      );
    end if;
  end loop;
end;
$block$;

-- Preserve the existing director-only password-reading workflow without
-- granting direct SELECT access to the password column.
create or replace function public.get_student_password_for_admin(p_matric text)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_password text;
begin
  if not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role in ('mudeer', 'assistant_mudeer')
  ) then
    raise exception 'Not authorized';
  end if;

  select s.password
  into v_password
  from public.students s
  where s.matric_number = p_matric
    and coalesce(s.deleted, false) = false;

  return v_password;
end;
$function$;

revoke all on function public.get_student_password_for_admin(text)
  from public, anon;
grant execute on function public.get_student_password_for_admin(text)
  to authenticated;

-- The administration password-reset card remains available to directors,
-- but password writes are performed through this role-checked RPC rather
-- than a broad direct UPDATE grant on the students table.
create or replace function public.admin_set_student_password(
  p_matric text,
  p_new_password text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_updated integer;
begin
  if not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role in ('mudeer', 'assistant_mudeer')
  ) then
    raise exception 'You are not authorised to reset student passwords.';
  end if;

  if p_matric is null or btrim(p_matric) = ''
     or p_new_password is null
     or length(p_new_password) < 6
     or length(p_new_password) > 1024 then
    raise exception 'Select a student and enter a password of at least 6 characters.';
  end if;

  update public.students
  set password = p_new_password,
      password_changed = true
  where matric_number = btrim(p_matric)
    and coalesce(deleted, false) = false;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$function$;

revoke all on function public.admin_set_student_password(text, text)
  from public, anon;
grant execute on function public.admin_set_student_password(text, text)
  to authenticated;
