-- Token-bound student profile editing. Students can update only their
-- own contact/profile fields; academic placement and account status remain
-- staff-controlled.

create or replace function public.update_student_profile(
  p_token text,
  p_fullname text,
  p_email text,
  p_whatsapp text,
  p_country text,
  p_passport_path text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_old_path text;
  v_passport_url text;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200 then
    return false;
  end if;

  select s.matric_number, s.passport_path
    into v_matric, v_old_path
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

  if p_fullname is null or length(btrim(p_fullname)) < 2
     or length(btrim(p_fullname)) > 120
     or p_email is null or length(btrim(p_email)) > 254
     or p_email !~* '^[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}$'
     or p_whatsapp is null or length(btrim(p_whatsapp)) < 6
     or length(btrim(p_whatsapp)) > 30
     or p_country is null or length(btrim(p_country)) < 2
     or length(btrim(p_country)) > 100 then
    raise exception 'Please provide valid profile details.';
  end if;

  if exists (
    select 1 from public.students s
    where lower(s.email) = lower(btrim(p_email))
      and s.matric_number <> v_matric
      and coalesce(s.deleted, false) = false
  ) then
    raise exception 'This email address is already in use.';
  end if;

  if p_passport_path is not null then
    if p_passport_path !~ '^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$' then
      raise exception 'The uploaded passport filename is invalid.';
    end if;
    v_passport_url :=
      'https://cjrpjekmqrckozrbtwps.supabase.co/storage/v1/object/public/passports/'
      || p_passport_path;
  end if;

  update public.students
  set fullname = btrim(p_fullname),
      email = lower(btrim(p_email)),
      whatsapp = btrim(p_whatsapp),
      country = btrim(p_country),
      passport_path = case when p_passport_path is null then passport_path else p_passport_path end,
      passport_url = case when p_passport_path is null then passport_url else v_passport_url end
  where matric_number = v_matric;

  return found;
end;
$function$;

revoke all on function public.update_student_profile(text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.update_student_profile(text, text, text, text, text, text)
  to anon, authenticated;
