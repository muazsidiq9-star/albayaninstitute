-- Student-facing academic records are returned only for the student
-- identified by a valid custom-session token. Staff policies on grades remain.

create or replace function public.get_student_academic_data(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_grades jsonb;
  v_monthly_payments jsonb;
  v_month_key text;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200 then
    return null;
  end if;

  select s.matric_number, s.fullname, s.level_arabic, s.batch,
         s.currency_due, s.status, s.plan_type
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'matric_number', g.matric_number,
    'level_arabic', g.level_arabic,
    'batch', g.batch,
    'course', g.course,
    'semester', g.semester,
    'assessment_score', g.assessment_score,
    'exam_score', g.exam_score,
    'total_score', g.total_score,
    'remark', g.remark,
    'status', g.status,
    'created_at', g.created_at
  ) order by g.created_at desc), '[]'::jsonb)
    into v_grades
  from public.grades g
  where g.matric_number = v_student.matric_number
    and g.released is true
    and coalesce(g.deleted, false) = false;

  v_month_key := to_char(now() at time zone 'Africa/Lagos', 'FMMonth YYYY');

  select coalesce(jsonb_agg(jsonb_build_object(
    'amount', p.amount,
    'currency', p.currency
  )), '[]'::jsonb)
    into v_monthly_payments
  from public.payments p
  where p.matric_number = v_student.matric_number
    and p.month = v_month_key
    and lower(btrim(coalesce(p.status, ''))) = 'paid'
    and coalesce(p.deleted, false) = false;

  return jsonb_build_object(
    'student', jsonb_build_object(
      'matric_number', v_student.matric_number,
      'fullname', v_student.fullname,
      'level_arabic', v_student.level_arabic,
      'batch', v_student.batch,
      'currency_due', v_student.currency_due,
      'status', v_student.status,
      'plan_type', v_student.plan_type
    ),
    'grades', coalesce(v_grades, '[]'::jsonb),
    'monthly_payments', coalesce(v_monthly_payments, '[]'::jsonb),
    'month', v_month_key
  );
end;
$function$;

revoke all on function public.get_student_academic_data(text)
  from public, anon, authenticated;
grant execute on function public.get_student_academic_data(text)
  to anon, authenticated;

-- Remove permissive public student-grade policies. Authenticated staff
-- policies remain available for teachers, HOD and administrators.
drop policy if exists "students insert grades" on public.grades;
drop policy if exists "students read grades" on public.grades;
drop policy if exists students_view_own_grades on public.grades;

revoke select, insert, update, delete on table public.grades from anon;
