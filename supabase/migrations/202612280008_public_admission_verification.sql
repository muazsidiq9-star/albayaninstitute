-- Public admission verification returns only non-sensitive details for
-- approved, non-deleted student records. It never exposes the students table.

create or replace function public.verify_admission_record(p_matric text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'fullname', s.fullname,
    'matric_number', s.matric_number,
    'level_arabic', s.level_arabic,
    'country', s.country
  )
  from public.students s
  where s.matric_number = btrim(p_matric)
    and coalesce(s.deleted, false) = false
    and coalesce(s.admission_approved, false) = true
  limit 1;
$function$;

revoke all on function public.verify_admission_record(text)
  from public, anon, authenticated;
grant execute on function public.verify_admission_record(text)
  to anon, authenticated;
