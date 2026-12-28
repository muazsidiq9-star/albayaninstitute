-- Preserve staff question authoring after removing public question reads.
-- Students receive a safe projection only through get_student_assessment_questions.

create policy questions_select_staff
  on public.questions
  for select
  to authenticated
  using (
    public.is_admin()
    or public.get_my_role() in ('teacher', 'h_o_d', 'registrar')
  );
