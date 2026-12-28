-- The students table contains password and sensitive profile fields.
-- Browser clients must use the narrow session RPCs rather than table SELECT.

drop policy if exists students_select_login on public.students;
drop policy if exists students_update_public on public.students;
drop policy if exists students_insert_public on public.students;

create policy students_select_staff
  on public.students
  for select to authenticated
  using (
    public.is_admin()
    or public.get_my_role() in (
      'registrar',
      'h_o_d',
      'teacher',
      'bursar',
      'admissions_officer'
    )
  );

revoke all privileges on table public.students from anon;

-- Remove any column-level grants as well as table-level grants.
do $block$
declare
  v_column record;
begin
  for v_column in
    select column_name
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'students'
  loop
    execute format(
      'revoke all privileges (%I) on table public.students from anon',
      v_column.column_name
    );
  end loop;
end;
$block$;
