-- Replace public student-answer history reads with a narrow, token-bound
-- lookup that returns only assessment IDs finalized by the current student.

create or replace function public.get_student_submitted_assessment_ids(
  p_token text,
  p_assessment_ids uuid[]
)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_ids uuid[];
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200
     or p_assessment_ids is null or cardinality(p_assessment_ids) > 1500 then
    return array[]::uuid[];
  end if;

  select s.matric_number
    into v_matric
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and lower(btrim(coalesce(s.status, ''))) = 'active'
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_matric is null then
    return array[]::uuid[];
  end if;

  select coalesce(array_agg(distinct sa.assessment_id), array[]::uuid[])
    into v_ids
  from public.student_answers sa
  where sa.matric_number = v_matric
    and sa.assessment_id = any(p_assessment_ids)
    and sa.is_final is true
    and coalesce(sa.deleted, false) = false;

  return v_ids;
end;
$function$;

revoke all on function public.get_student_submitted_assessment_ids(text, uuid[])
  from public, anon, authenticated;
grant execute on function public.get_student_submitted_assessment_ids(text, uuid[])
  to anon, authenticated;

-- No browser client should read or write raw answer rows. Students use the
-- token-bound save/finalize/history RPCs. Administrators retain read/update/
-- delete through authenticated staff access.
drop policy if exists student_answers_insert_public on public.student_answers;
drop policy if exists student_answers_select_public on public.student_answers;

create policy student_answers_select_admin
  on public.student_answers
  for select to authenticated
  using (public.is_admin());

revoke select, insert, update, delete on table public.student_answers from anon;
revoke insert on table public.student_answers from authenticated;

-- Attempt rows are now created and read only inside SECURITY DEFINER RPCs.
-- Admin reset/preview workflows use their dedicated RPC endpoints.
drop policy if exists exam_attempts_delete_admin on public.exam_attempts;
drop policy if exists exam_attempts_insert_public on public.exam_attempts;
drop policy if exists exam_attempts_select_public on public.exam_attempts;
drop policy if exists exam_attempts_update_admin on public.exam_attempts;
drop policy if exists "students manage own attempt" on public.exam_attempts;

revoke all on table public.exam_attempts from anon, authenticated;

-- The legacy readable view bypasses the table's RLS and exposes attempt
-- metadata, including student matric numbers. Student and staff workflows
-- now use token-bound or role-checked RPCs instead.
revoke all on table public.exam_attempts_readable from public, anon, authenticated;
