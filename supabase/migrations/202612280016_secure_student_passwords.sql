-- Secure student passwords while preserving the existing custom student login.
-- Password hashes are stored in a private table, not in students.password,
-- so broad staff student-record queries cannot expose credential hashes.

create table if not exists public.student_password_credentials (
  matric_number text primary key,
  password_hash text not null,
  updated_at timestamptz not null default now(),
  constraint student_password_hash_bcrypt
    check (password_hash ~ '^[$]2[aby][$]')
);

alter table public.student_password_credentials enable row level security;
revoke all on table public.student_password_credentials from public, anon, authenticated;

-- Preserve existing credentials. Accounts without a separately assigned
-- password currently use their matric number as the initial password.
insert into public.student_password_credentials (matric_number, password_hash)
select
  s.matric_number,
  case
    when s.password ~ '^[$]2[aby][$]' then s.password
    else extensions.crypt(
      coalesce(nullif(s.password, ''), s.matric_number),
      extensions.gen_salt('bf', 12)
    )
  end
from public.students s
where s.matric_number is not null
on conflict (matric_number) do nothing;

-- Remove all readable legacy password values from the student records.
update public.students
set password = null,
    password_changed = true
where matric_number is not null;

-- Keep the existing login response and 14-day session behaviour, but verify
-- changed passwords against bcrypt hashes in the private credentials table.
create or replace function public.login_student_with_session(
  p_email text,
  p_password text
)
returns table (
  matric_number text,
  fullname text,
  email text,
  level_arabic text,
  batch text,
  country text,
  plan_type text,
  account_status text,
  session_token text,
  session_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_valid boolean := false;
  v_token text;
  v_expires_at timestamptz;
begin
  if p_email is null or p_password is null
     or length(p_email) > 320 or length(p_password) > 1024 then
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
    s.password_changed,
    c.password_hash
  into v_student
  from public.students as s
  left join public.student_password_credentials as c
    on c.matric_number = s.matric_number
  where lower(s.email) = lower(btrim(p_email))
    and coalesce(s.deleted, false) = false
  limit 1;

  if not found then
    return;
  end if;

  if coalesce(v_student.password_changed, false) then
    if v_student.password_hash is not null then
      v_valid :=
        extensions.crypt(p_password, v_student.password_hash) = v_student.password_hash;
    end if;
  else
    -- Compatibility for newly created accounts that have not yet had a
    -- password assigned: the matric number remains their initial credential.
    v_valid := (v_student.matric_number = p_password);
  end if;

  if not coalesce(v_valid, false) then
    return;
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_expires_at := now() + interval '14 days';

  insert into public.student_sessions (token_hash, matric_number, expires_at)
  values (
    encode(extensions.digest(v_token, 'sha256'), 'hex'),
    v_student.matric_number,
    v_expires_at
  );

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
    v_token,
    v_expires_at;
end;
$function$;

revoke all on function public.login_student_with_session(text, text) from public;
grant execute on function public.login_student_with_session(text, text) to anon, authenticated;

-- A student can change only their own password using a currently valid
-- server-issued student session. Other sessions are revoked after a change.
drop function if exists public.change_student_password(text, text, text);

create function public.change_student_password(
  p_token text,
  p_current_password text,
  p_new_password text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_token_hash text;
  v_current_valid boolean := false;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200
     or p_current_password is null
     or p_new_password is null
     or length(p_new_password) < 8
     or length(p_new_password) > 1024 then
    return false;
  end if;

  v_token_hash := encode(extensions.digest(p_token, 'sha256'), 'hex');

  select s.matric_number, s.password_changed, c.password_hash
  into v_student
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  left join public.student_password_credentials c
    on c.matric_number = s.matric_number
  where ss.token_hash = v_token_hash
    and ss.revoked_at is null
    and ss.expires_at > now()
    and coalesce(s.deleted, false) = false
  limit 1;

  if not found then
    return false;
  end if;

  if coalesce(v_student.password_changed, false) then
    if v_student.password_hash is not null then
      v_current_valid :=
        extensions.crypt(p_current_password, v_student.password_hash) = v_student.password_hash;
    end if;
  else
    v_current_valid := (p_current_password = v_student.matric_number);
  end if;

  if not coalesce(v_current_valid, false) then
    return false;
  end if;

  insert into public.student_password_credentials (matric_number, password_hash, updated_at)
  values (
    v_student.matric_number,
    extensions.crypt(p_new_password, extensions.gen_salt('bf', 12)),
    now()
  )
  on conflict (matric_number) do update
    set password_hash = excluded.password_hash,
        updated_at = excluded.updated_at;

  update public.students
  set password = null,
      password_changed = true
  where matric_number = v_student.matric_number;

  update public.student_sessions
  set revoked_at = now()
  where matric_number = v_student.matric_number
    and token_hash <> v_token_hash
    and revoked_at is null;

  return true;
end;
$function$;

revoke all on function public.change_student_password(text, text, text)
  from public;
grant execute on function public.change_student_password(text, text, text)
  to anon, authenticated;

-- The existing admin dashboard's password-setting workflow now uses this
-- server-side operation instead of updating the students table directly.
create table if not exists public.student_password_reset_audit (
  id bigint generated always as identity primary key,
  matric_number text not null,
  changed_by uuid not null,
  changed_at timestamptz not null default now()
);

alter table public.student_password_reset_audit enable row level security;
revoke all on table public.student_password_reset_audit from public, anon, authenticated;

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
  v_actor uuid;
  v_updated integer;
begin
  if not public.is_admin() then
    raise exception 'You are not authorised to reset student passwords.';
  end if;

  if p_matric is null or btrim(p_matric) = ''
     or p_new_password is null
     or length(p_new_password) < 8
     or length(p_new_password) > 1024 then
    raise exception 'Select a student and enter a password of at least 8 characters.';
  end if;

  v_actor := auth.uid();

  update public.students
  set password = null,
      password_changed = true
  where matric_number = btrim(p_matric)
    and coalesce(deleted, false) = false;

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    return false;
  end if;

  insert into public.student_password_credentials (matric_number, password_hash, updated_at)
  values (
    btrim(p_matric),
    extensions.crypt(p_new_password, extensions.gen_salt('bf', 12)),
    now()
  )
  on conflict (matric_number) do update
    set password_hash = excluded.password_hash,
        updated_at = excluded.updated_at;

  update public.student_sessions
  set revoked_at = now()
  where matric_number = btrim(p_matric)
    and revoked_at is null;

  insert into public.student_password_reset_audit (matric_number, changed_by)
  values (btrim(p_matric), v_actor);

  return true;
end;
$function$;

revoke all on function public.admin_set_student_password(text, text)
  from public, anon;
grant execute on function public.admin_set_student_password(text, text)
  to authenticated;

-- Disable the unsafe email-only reset endpoint and the legacy plaintext login.
-- Students are assisted through the authenticated admin dashboard instead.
revoke all on function public.reset_student_password_by_email(text)
  from public, anon, authenticated;

revoke all on function public.verify_student_login(text, text)
  from public, anon, authenticated;
