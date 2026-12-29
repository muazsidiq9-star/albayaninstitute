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
  v_payments jsonb;
  v_outstanding_fees jsonb;
  v_current_fee_status jsonb;
  v_month_key text;
begin
  if p_token is null or length(p_token) < 40 or length(p_token) > 200 then
    return null;
  end if;

  select s.matric_number, s.fullname, s.email, s.whatsapp,
         s.level_arabic, s.batch, s.country, s.passport_url, s.passport_path,
         s.currency_due, s.status, s.plan_type, s.admission_approved
    into v_student
  from public.student_sessions ss
  join public.students s on s.matric_number = ss.matric_number
  where ss.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and ss.revoked_at is null
    and ss.expires_at > now()
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_student.matric_number is null then
    return null;
  end if;

  if lower(btrim(coalesce(v_student.status, ''))) = 'active' then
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
  else
    v_grades := '[]'::jsonb;
  end if;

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

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'amount', p.amount,
    'currency', p.currency,
    'month', p.month,
    'status', p.status,
    'created_at', p.created_at,
    'payment_date', p.payment_date,
    'payment_method', p.payment_method,
    'receipt_url', p.receipt_url,
    'verification_status', p.verification_status,
    'country', p.country,
    'plan_type', p.plan_type,
    'batch', p.batch
  ) order by p.created_at asc), '[]'::jsonb)
    into v_payments
  from public.payments p
  where p.matric_number = v_student.matric_number
    and coalesce(p.deleted, false) = false;

  select coalesce(jsonb_agg(jsonb_build_object(
    'month', f.month,
    'amount_due', f.amount_due,
    'currency', f.currency
  )), '[]'::jsonb)
    into v_outstanding_fees
  from public.student_fee_status f
  where f.matric_number = v_student.matric_number
    and lower(btrim(coalesce(f.status, ''))) = 'unpaid'
    and coalesce(f.deleted, false) = false;

  select coalesce(jsonb_agg(jsonb_build_object(
    'status', f.status,
    'amount_due', f.amount_due,
    'currency', f.currency
  )), '[]'::jsonb)
    into v_current_fee_status
  from public.student_fee_status f
  where f.matric_number = v_student.matric_number
    and f.month = v_month_key
    and coalesce(f.deleted, false) = false;

  return jsonb_build_object(
    'student', jsonb_build_object(
      'matric_number', v_student.matric_number,
      'fullname', v_student.fullname,
      'email', v_student.email,
      'whatsapp', v_student.whatsapp,
      'level_arabic', v_student.level_arabic,
      'batch', v_student.batch,
      'country', v_student.country,
      'passport_url', v_student.passport_url,
      'passport_path', v_student.passport_path,
      'currency_due', v_student.currency_due,
      'status', v_student.status,
      'plan_type', v_student.plan_type,
      'admission_approved', v_student.admission_approved
    ),
    'grades', coalesce(v_grades, '[]'::jsonb),
    'monthly_payments', coalesce(v_monthly_payments, '[]'::jsonb),
    'payments', coalesce(v_payments, '[]'::jsonb),
    'outstanding_fees', coalesce(v_outstanding_fees, '[]'::jsonb),
    'current_fee_status', coalesce(v_current_fee_status, '[]'::jsonb),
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
