-- Certificates are private student records. Students retrieve only their
-- own certificate list through a verified custom session.

create or replace function public.get_student_certificates(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_academic jsonb;
  v_matric text;
  v_certs jsonb;
begin
  v_academic := public.get_student_academic_data(p_token);
  if v_academic is null or v_academic->'student' is null then
    return null;
  end if;

  if lower(coalesce(v_academic->'student'->>'status', '')) <> 'active' then
    return null;
  end if;

  v_matric := v_academic->'student'->>'matric_number';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'matric_number', c.matric_number,
    'student_name', c.student_name,
    'course_name', c.course_name,
    'level', c.level,
    'issued_by', c.issued_by,
    'issued_at', c.issued_at,
    'deleted', c.deleted,
    'revoked', c.revoked,
    'grade_note', c.grade_note,
    'batch', c.batch,
    'cert_type', c.cert_type
  ) order by c.issued_at desc), '[]'::jsonb)
    into v_certs
  from public.certificates c
  where c.matric_number = v_matric
    and coalesce(c.revoked, false) = false
    and coalesce(c.deleted, false) = false;

  return jsonb_build_object(
    'student', v_academic->'student',
    'current_fee_status', v_academic->'current_fee_status',
    'outstanding_fees', v_academic->'outstanding_fees',
    'certificates', coalesce(v_certs, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.get_student_certificates(text)
  from public, anon, authenticated;
grant execute on function public.get_student_certificates(text)
  to anon, authenticated;

drop policy if exists certificates_select_public on public.certificates;
create policy certificates_select_admin
  on public.certificates
  for select to authenticated
  using (public.is_admin());

revoke select on table public.certificates from anon;
