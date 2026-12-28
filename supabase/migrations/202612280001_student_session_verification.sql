-- Student custom-session verification foundation.
-- This migration is intentionally additive. It does not change existing table
-- policies or academic write paths; those are handled in later staged changes.

create or replace function public.verify_student_session(p_token text)
returns table (
  matric_number text,
  fullname text,
  email text,
  level_arabic text,
  batch text,
  country text,
  plan_type text,
  account_status text,
  session_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200 then
    return;
  end if;

  select
    s.matric_number,
    s.fullname,
    s.email,
    s.level_arabic,
    s.batch,
    s.country,
    s.plan_type,
    s.status,
    ss.expires_at
  into v_student
  from public.student_sessions as ss
  join public.students as s
    on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and coalesce(s.deleted, false) = false
  limit 1;

  if not found then
    return;
  end if;

  return query
  select
    v_student.matric_number::text,
    v_student.fullname::text,
    v_student.email::text,
    v_student.level_arabic::text,
    v_student.batch::text,
    v_student.country::text,
    v_student.plan_type::text,
    v_student.status::text,
    v_student.expires_at;
end;
$function$;

revoke all on function public.verify_student_session(text) from public;
grant execute on function public.verify_student_session(text) to anon, authenticated;

-- Keep the existing student login RPC available to the custom student client,
-- while removing implicit PUBLIC execution.
revoke all on function public.login_student_with_session(text, text) from public;
grant execute on function public.login_student_with_session(text, text) to anon, authenticated;

-- The token table remains inaccessible directly to browser roles.
revoke all on table public.student_sessions from anon, authenticated;
