-- Secure student attendance and staff attendance scope.
-- Student check-ins now require the server-verifiable custom student session.
-- Existing attendance rows and session links are preserved.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.staff_can_access_attendance_session(p_session_id bigint)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text;
begin
  if (select auth.uid()) is null then
    return false;
  end if;

  select p.role
    into v_role
  from public.profiles p
  where p.id = (select auth.uid())
  limit 1;

  if v_role in ('mudeer', 'assistant_mudeer', 'h_o_d', 'registrar') then
    return true;
  end if;

  if v_role in ('teacher', 'admissions_officer') then
    return exists (
      select 1
      from public.attendance_sessions s
      where s.id = p_session_id
        and s.created_by = (select auth.uid())
    );
  end if;

  return false;
end;
$function$;

revoke all on function private.staff_can_access_attendance_session(bigint)
  from public, anon;
grant execute on function private.staff_can_access_attendance_session(bigint)
  to authenticated;

-- Remove the permissive legacy policies, including bootstrap policies that
-- allowed every authenticated staff account to read every attendance row.
do $block$
declare
  v_policy record;
begin
  for v_policy in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('attendance_records', 'attendance_sessions')
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      v_policy.policyname, v_policy.schemaname, v_policy.tablename
    );
  end loop;
end;
$block$;

alter table public.attendance_sessions enable row level security;
alter table public.attendance_records enable row level security;

revoke all privileges on table public.attendance_sessions from public, anon, authenticated;
revoke all privileges on table public.attendance_records from public, anon, authenticated;

grant select, insert, update, delete on table public.attendance_sessions to authenticated;
grant select, insert, update, delete on table public.attendance_records to authenticated;

create policy attendance_sessions_staff_select
on public.attendance_sessions
for select to authenticated
using (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d', 'registrar')
  or (
    public.get_my_role() in ('teacher', 'admissions_officer')
    and created_by = (select auth.uid())
  )
);

create policy attendance_sessions_staff_insert
on public.attendance_sessions
for insert to authenticated
with check (
  created_by = (select auth.uid())
  and public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d', 'teacher')
);

create policy attendance_sessions_staff_update
on public.attendance_sessions
for update to authenticated
using (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d')
  or (
    public.get_my_role() = 'teacher'
    and created_by = (select auth.uid())
  )
)
with check (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d')
  or (
    public.get_my_role() = 'teacher'
    and created_by = (select auth.uid())
  )
);

create policy attendance_sessions_staff_delete
on public.attendance_sessions
for delete to authenticated
using (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d')
  or (
    public.get_my_role() = 'teacher'
    and created_by = (select auth.uid())
  )
);

create policy attendance_records_staff_select
on public.attendance_records
for select to authenticated
using (private.staff_can_access_attendance_session(session_id));

create policy attendance_records_staff_insert
on public.attendance_records
for insert to authenticated
with check (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d')
  or (
    public.get_my_role() = 'teacher'
    and private.staff_can_access_attendance_session(session_id)
  )
);

create policy attendance_records_staff_update
on public.attendance_records
for update to authenticated
using (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d')
  or (
    public.get_my_role() = 'teacher'
    and private.staff_can_access_attendance_session(session_id)
  )
)
with check (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d')
  or (
    public.get_my_role() = 'teacher'
    and private.staff_can_access_attendance_session(session_id)
  )
);

create policy attendance_records_staff_delete
on public.attendance_records
for delete to authenticated
using (
  public.get_my_role() in ('mudeer', 'assistant_mudeer', 'h_o_d')
  or (
    public.get_my_role() = 'teacher'
    and private.staff_can_access_attendance_session(session_id)
  )
);

-- Student-facing attendance lookup is tied to the custom session token.
create or replace function public.get_student_attendance_session(
  p_attendance_token text,
  p_student_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_session public.attendance_sessions%rowtype;
begin
  select *
    into v_student
  from public.verify_student_session(p_student_token);

  if not found then
    return jsonb_build_object('found', false, 'reason', 'invalid_student_session');
  end if;

  if lower(coalesce(v_student.account_status, '')) <> 'active' then
    return jsonb_build_object('found', false, 'reason', 'account_inactive');
  end if;

  select *
    into v_session
  from public.attendance_sessions s
  where s.attendance_token = p_attendance_token
    and coalesce(s.deleted, false) = false
  limit 1;

  if not found then
    return jsonb_build_object('found', false, 'reason', 'invalid_token');
  end if;

  return jsonb_build_object(
    'found', true,
    'id', v_session.id,
    'title', v_session.title,
    'level', v_session.level,
    'batch', v_session.batch,
    'opens_at', v_session.opens_at,
    'closes_at', v_session.closes_at,
    'is_active', v_session.is_active,
    'platform_link', v_session.platform_link
  );
end;
$function$;

create or replace function public.mark_student_attendance(
  p_attendance_token text,
  p_student_token text,
  p_user_agent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_session public.attendance_sessions%rowtype;
  v_already_exists boolean;
begin
  select *
    into v_student
  from public.verify_student_session(p_student_token);

  if not found then
    return jsonb_build_object('success', false, 'reason', 'invalid_student_session');
  end if;

  if lower(coalesce(v_student.account_status, '')) <> 'active' then
    return jsonb_build_object('success', false, 'reason', 'account_inactive');
  end if;

  select *
    into v_session
  from public.attendance_sessions s
  where s.attendance_token = p_attendance_token
    and coalesce(s.deleted, false) = false
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'reason', 'invalid_token');
  end if;

  if not coalesce(v_session.is_active, false) then
    return jsonb_build_object('success', false, 'reason', 'session_inactive');
  end if;

  if now() < v_session.opens_at then
    return jsonb_build_object(
      'success', false, 'reason', 'not_open_yet', 'opens_at', v_session.opens_at
    );
  end if;

  if now() > v_session.closes_at then
    return jsonb_build_object(
      'success', false, 'reason', 'closed', 'closes_at', v_session.closes_at
    );
  end if;

  select exists (
    select 1
    from public.attendance_records r
    where r.session_id = v_session.id
      and r.student_matric = v_student.matric_number
      and coalesce(r.deleted, false) = false
  ) into v_already_exists;

  if v_already_exists then
    return jsonb_build_object(
      'success', true,
      'already_marked', true,
      'session_title', v_session.title,
      'platform_link', v_session.platform_link
    );
  end if;

  insert into public.attendance_records (
    session_id, student_matric, user_agent
  )
  values (
    v_session.id, v_student.matric_number, left(coalesce(p_user_agent, ''), 1000)
  );

  return jsonb_build_object(
    'success', true,
    'already_marked', false,
    'session_title', v_session.title,
    'platform_link', v_session.platform_link
  );
exception
  when unique_violation then
    return jsonb_build_object(
      'success', true,
      'already_marked', true,
      'session_title', v_session.title,
      'platform_link', v_session.platform_link
    );
end;
$function$;

revoke all on function public.get_student_attendance_session(text, text)
  from public;
revoke all on function public.mark_student_attendance(text, text, text)
  from public;
grant execute on function public.get_student_attendance_session(text, text)
  to anon, authenticated;
grant execute on function public.mark_student_attendance(text, text, text)
  to anon, authenticated;

-- Disable the old RPCs that trusted a browser-supplied matric number.
revoke all on function public.get_session_by_token(text)
  from public, anon, authenticated;
revoke all on function public.mark_attendance(text, text, text, text)
  from public, anon, authenticated;
