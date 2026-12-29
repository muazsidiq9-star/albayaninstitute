-- Allow a student to revoke the current custom session during logout.
create or replace function public.revoke_student_session(p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_updated integer;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200 then
    return false;
  end if;

  update public.student_sessions
  set revoked_at = now()
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and revoked_at is null;

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$function$;

revoke all on function public.revoke_student_session(text)
  from public, anon, authenticated;
grant execute on function public.revoke_student_session(text)
  to anon, authenticated;
