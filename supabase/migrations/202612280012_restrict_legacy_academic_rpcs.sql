-- Remove direct browser execution of legacy grading/payment eligibility
-- helpers. Student submission now goes through finalize_student_assessment.

revoke all on function public.grade_student_assessment(text, uuid)
  from public, anon, authenticated;
grant execute on function public.grade_student_assessment(text, uuid)
  to service_role;

revoke all on function public.grade_student_assessment_full(text, uuid)
  from public, anon, authenticated;
grant execute on function public.grade_student_assessment_full(text, uuid)
  to service_role;

revoke all on function public.can_attempt_assessment(text, integer)
  from public, anon, authenticated;
grant execute on function public.can_attempt_assessment(text, integer)
  to service_role;
