-- Replace the public student password reset endpoint with a one-time
-- email verification code consumed only by the server-side recovery function.

create or replace function public.lookup_student_password_recovery_target(p_email text)
returns table (
  matric_number text,
  fullname text,
  email text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select s.matric_number, s.fullname, s.email
  from public.students s
  where lower(btrim(s.email)) = lower(btrim(p_email))
    and coalesce(s.deleted, false) = false
  limit 1;
$function$;

revoke all on function public.lookup_student_password_recovery_target(text)
  from public, anon, authenticated;
grant execute on function public.lookup_student_password_recovery_target(text)
  to service_role;

create table if not exists public.student_password_reset_codes (
  id uuid primary key default gen_random_uuid(),
  matric_number text not null,
  email_hash text not null,
  code_hash text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  consumed_at timestamptz
);

create index if not exists student_password_reset_codes_email_created_idx
  on public.student_password_reset_codes (email_hash, created_at desc);

create unique index if not exists student_password_reset_codes_one_active_idx
  on public.student_password_reset_codes (email_hash)
  where consumed_at is null;

alter table public.student_password_reset_codes enable row level security;
revoke all privileges on table public.student_password_reset_codes
  from public, anon, authenticated;
grant all privileges on table public.student_password_reset_codes
  to service_role;

create or replace function public.consume_student_password_reset_code(
  p_email_hash text,
  p_code_hash text,
  p_new_password text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_reset public.student_password_reset_codes%rowtype;
  v_updated integer;
begin
  if p_email_hash is null or length(p_email_hash) <> 64
     or p_code_hash is null or length(p_code_hash) <> 64
     or p_new_password is null or length(p_new_password) < 6
     or length(p_new_password) > 1024 then
    return false;
  end if;

  select *
    into v_reset
  from public.student_password_reset_codes r
  where r.email_hash = p_email_hash
    and r.consumed_at is null
  order by r.created_at desc
  limit 1
  for update;

  if not found then
    return false;
  end if;

  if v_reset.expires_at <= now() or v_reset.attempts >= 5 then
    update public.student_password_reset_codes
      set consumed_at = now()
    where id = v_reset.id;
    return false;
  end if;

  if v_reset.code_hash <> p_code_hash then
    update public.student_password_reset_codes
      set attempts = least(attempts + 1, 5)
    where id = v_reset.id;
    return false;
  end if;

  update public.students s
    set password = p_new_password,
        password_changed = true
  where s.matric_number = v_reset.matric_number
    and coalesce(s.deleted, false) = false;

  get diagnostics v_updated = row_count;

  if v_updated <> 1 then
    return false;
  end if;

  update public.student_password_reset_codes
    set consumed_at = now()
  where id = v_reset.id;

  return true;
end;
$function$;

revoke all on function public.consume_student_password_reset_code(text, text, text)
  from public, anon, authenticated;
grant execute on function public.consume_student_password_reset_code(text, text, text)
  to service_role;

-- The old RPC returned a newly generated password to any caller who knew
-- the student's email address. Disable it for browser roles.
revoke all on function public.reset_student_password_by_email(text)
  from public, anon, authenticated;
