-- Public student registration is routed through a narrow RPC so an
-- anonymous caller cannot set account status, password, admission approval,
-- deletion flags, or other staff-controlled columns.

create or replace function public.student_email_is_registered(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.students s
    where lower(s.email) = lower(btrim(p_email))
  );
$function$;

revoke all on function public.student_email_is_registered(text)
  from public, anon, authenticated;
grant execute on function public.student_email_is_registered(text)
  to anon, authenticated;

create or replace function public.register_student_application(p_application jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_fullname text;
  v_email text;
  v_country text;
  v_plan text;
  v_amount numeric;
  v_currency text;
  v_passport_path text;
  v_matric text;
  v_african boolean;
begin
  if p_application is null or pg_column_size(p_application) > 30000 then
    raise exception 'Invalid registration details.';
  end if;

  v_fullname := btrim(coalesce(p_application->>'fullname', ''));
  v_email := lower(btrim(coalesce(p_application->>'email', '')));
  v_country := btrim(coalesce(p_application->>'country', ''));
  v_plan := btrim(coalesce(p_application->>'plan_type', ''));
  v_passport_path := nullif(btrim(coalesce(p_application->>'passport_path', '')), '');

  if length(v_fullname) < 2
     or length(v_fullname) > 120
     or v_email !~* '^[A-Z0-9._%+\\-]+@[A-Z0-9.\\-]+\\.[A-Z]{2,}$'
     or length(v_country) < 2
     or length(v_country) > 100
     or (case
       when coalesce(p_application->>'age', '') ~ '^[0-9]{1,3}$'
         then (p_application->>'age')::integer between 1 and 120
       else false
     end) is not true
     or nullif(btrim(p_application->>'gender'), '') is null
     or nullif(btrim(p_application->>'whatsapp'), '') is null
     or nullif(btrim(p_application->>'level_arabic'), '') is null
     or nullif(btrim(p_application->>'read_quran'), '') is null
     or nullif(btrim(p_application->>'attend_online'), '') is null then
    raise exception 'Please provide valid name, email, country, age and required application details.';
  end if;

  -- Preserve the existing unique-email behaviour, including soft-deleted
  -- records, so a previously registered email cannot create a second account.
  if exists (
    select 1
    from public.students s
    where lower(s.email) = v_email
  ) then
    raise exception 'This email is already registered.';
  end if;

  v_african := lower(v_country) = any(array[
    'algeria','angola','benin','botswana','burkina faso','burundi',
    'cabo verde','cape verde','cameroon','central african republic','chad',
    'comoros','democratic republic of the congo','dr congo','congo',
    'republic of the congo','djibouti','egypt','equatorial guinea',
    'eritrea','eswatini','swaziland','ethiopia','gabon','gambia',
    'ghana','guinea','guinea-bissau','ivory coast','cote d''ivoire',
    'côte d''ivoire','kenya','lesotho','liberia','libya','madagascar',
    'malawi','mali','mauritania','mauritius','morocco','mozambique',
    'namibia','niger','nigeria','rwanda','sao tome and principe',
    'senegal','seychelles','sierra leone','somalia','south africa',
    'south sudan','sudan','tanzania','togo','tunisia','uganda',
    'zambia','zimbabwe'
  ]);

  if lower(v_country) = 'nigeria' then
    if v_plan = 'General' then v_amount := 10000; v_currency := 'NGN';
    elsif v_plan = 'Premium' then v_amount := 50000; v_currency := 'NGN';
    else raise exception 'Please select a valid plan.';
    end if;
  elsif lower(v_country) = 'ghana' then
    if v_plan = 'General' then v_amount := 100; v_currency := 'GHS';
    elsif v_plan = 'Premium' then v_amount := 500; v_currency := 'GHS';
    else raise exception 'Please select a valid plan.';
    end if;
  elsif lower(v_country) = 'sierra leone' then
    if v_plan = 'General' then v_amount := 200; v_currency := 'SLE';
    elsif v_plan = 'Premium' then v_amount := 1000; v_currency := 'SLE';
    else raise exception 'Please select a valid plan.';
    end if;
  elsif v_african then
    if v_plan = 'General' then v_amount := 10; v_currency := 'USD';
    elsif v_plan = 'Premium' then v_amount := 50; v_currency := 'USD';
    else raise exception 'Please select a valid plan.';
    end if;
  else
    if v_plan <> 'Premium' then
      raise exception 'Only the Premium plan is available for this country.';
    end if;
    v_amount := 50;
    v_currency := 'USD';
  end if;

  if v_passport_path is not null
     and v_passport_path !~ '^passport_[0-9]+\.jpg$' then
    raise exception 'The passport filename is invalid.';
  end if;

  insert into public.students (
    fullname, email, gender, age, nationality, country, whatsapp,
    level_arabic, read_quran, attend_online, hear_about, class_time,
    reason_arabic, additional, passport_url, passport_path, plan_type,
    payment_status, amount_due, currency_due, batch, enrolling_for,
    guardian_name, level_description, preferred_days, state,
    status, admission_approved
  )
  values (
    v_fullname,
    v_email,
    btrim(p_application->>'gender'),
    (p_application->>'age')::integer,
    coalesce(nullif(btrim(p_application->>'nationality'), ''), v_country),
    v_country,
    btrim(p_application->>'whatsapp'),
    btrim(p_application->>'level_arabic'),
    btrim(p_application->>'read_quran'),
    btrim(p_application->>'attend_online'),
    coalesce(nullif(btrim(p_application->>'hear_about'), ''), 'Optional'),
    coalesce(nullif(btrim(p_application->>'class_time'), ''), 'Optional'),
    coalesce(nullif(btrim(p_application->>'reason_arabic'), ''), 'Optional'),
    coalesce(nullif(btrim(p_application->>'additional'), ''), 'Optional'),
    case when v_passport_path is null then null else
      'https://cjrpjekmqrckozrbtwps.supabase.co/storage/v1/object/public/passports/' || v_passport_path
    end,
    v_passport_path,
    v_plan,
    'unpaid',
    v_amount,
    v_currency,
    nullif(btrim(p_application->>'batch'), ''),
    nullif(btrim(p_application->>'enrolling_for'), ''),
    nullif(btrim(p_application->>'guardian_name'), ''),
    nullif(btrim(p_application->>'level_description'), ''),
    nullif(btrim(p_application->>'preferred_days'), ''),
    nullif(btrim(p_application->>'state'), ''),
    'inactive',
    false
  )
  returning matric_number into v_matric;

  return v_matric;
end;
$function$;

revoke all on function public.register_student_application(jsonb)
  from public, anon, authenticated;
grant execute on function public.register_student_application(jsonb)
  to anon, authenticated;

drop policy if exists students_insert_public on public.students;
drop policy if exists students_insert_staff on public.students;
create policy students_insert_staff
  on public.students
  for insert to authenticated
  with check (
    public.is_admin()
    or public.get_my_role() in ('registrar', 'h_o_d')
  );

revoke insert on table public.students from anon;

         then (p_application->>'age')::integer between 1 and 120
       else false
     end
     or nullif(btrim(p_application->>'gender'), '') is null
     or nullif(btrim(p_application->>'whatsapp'), '') is null
     or nullif(btrim(p_application->>'level_arabic'), '') is null
     or nullif(btrim(p_application->>'read_quran'), '') is null
     or nullif(btrim(p_application->>'attend_online'), '') is null then
    raise exception 'Please provide valid name, email, country, age and required application details.';
  end if;

  -- Preserve the existing unique-email behaviour, including soft-deleted
  -- records, so a previously registered email cannot create a second account.
  if exists (
    select 1
    from public.students s
    where lower(s.email) = v_email
  ) then
    raise exception 'This email is already registered.';
  end if;

  v_african := lower(v_country) = any(array[
    'algeria','angola','benin','botswana','burkina faso','burundi',
    'cabo verde','cape verde','cameroon','central african republic','chad',
    'comoros','democratic republic of the congo','dr congo','congo',
    'republic of the congo','djibouti','egypt','equatorial guinea',
    'eritrea','eswatini','swaziland','ethiopia','gabon','gambia',
    'ghana','guinea','guinea-bissau','ivory coast','cote d''ivoire',
    'côte d''ivoire','kenya','lesotho','liberia','libya','madagascar',
    'malawi','mali','mauritania','mauritius','morocco','mozambique',
    'namibia','niger','nigeria','rwanda','sao tome and principe',
    'senegal','seychelles','sierra leone','somalia','south africa',
    'south sudan','sudan','tanzania','togo','tunisia','uganda',
    'zambia','zimbabwe'
  ]);

  if lower(v_country) = 'nigeria' then
    if v_plan = 'General' then v_amount := 10000; v_currency := 'NGN';
    elsif v_plan = 'Premium' then v_amount := 50000; v_currency := 'NGN';
    else raise exception 'Please select a valid plan.';
    end if;
  elsif lower(v_country) = 'ghana' then
    if v_plan = 'General' then v_amount := 100; v_currency := 'GHS';
    elsif v_plan = 'Premium' then v_amount := 500; v_currency := 'GHS';
    else raise exception 'Please select a valid plan.';
    end if;
  elsif lower(v_country) = 'sierra leone' then
    if v_plan = 'General' then v_amount := 200; v_currency := 'SLE';
    elsif v_plan = 'Premium' then v_amount := 1000; v_currency := 'SLE';
    else raise exception 'Please select a valid plan.';
    end if;
  elsif v_african then
    if v_plan = 'General' then v_amount := 10; v_currency := 'USD';
    elsif v_plan = 'Premium' then v_amount := 50; v_currency := 'USD';
    else raise exception 'Please select a valid plan.';
    end if;
  else
    if v_plan <> 'Premium' then
      raise exception 'Only the Premium plan is available for this country.';
    end if;
    v_amount := 50;
    v_currency := 'USD';
  end if;

  if v_passport_path is not null
     and v_passport_path !~ '^passport_[0-9]+\.jpg$' then
    raise exception 'The passport filename is invalid.';
  end if;

  insert into public.students (
    fullname, email, gender, age, nationality, country, whatsapp,
    level_arabic, read_quran, attend_online, hear_about, class_time,
    reason_arabic, additional, passport_url, passport_path, plan_type,
    payment_status, amount_due, currency_due, batch, enrolling_for,
    guardian_name, level_description, preferred_days, state,
    status, admission_approved
  )
  values (
    v_fullname,
    v_email,
    btrim(p_application->>'gender'),
    (p_application->>'age')::integer,
    coalesce(nullif(btrim(p_application->>'nationality'), ''), v_country),
    v_country,
    btrim(p_application->>'whatsapp'),
    btrim(p_application->>'level_arabic'),
    btrim(p_application->>'read_quran'),
    btrim(p_application->>'attend_online'),
    coalesce(nullif(btrim(p_application->>'hear_about'), ''), 'Optional'),
    coalesce(nullif(btrim(p_application->>'class_time'), ''), 'Optional'),
    coalesce(nullif(btrim(p_application->>'reason_arabic'), ''), 'Optional'),
    coalesce(nullif(btrim(p_application->>'additional'), ''), 'Optional'),
    case when v_passport_path is null then null else
      'https://cjrpjekmqrckozrbtwps.supabase.co/storage/v1/object/public/passports/' || v_passport_path
    end,
    v_passport_path,
    v_plan,
    'unpaid',
    v_amount,
    v_currency,
    nullif(btrim(p_application->>'batch'), ''),
    nullif(btrim(p_application->>'enrolling_for'), ''),
    nullif(btrim(p_application->>'guardian_name'), ''),
    nullif(btrim(p_application->>'level_description'), ''),
    nullif(btrim(p_application->>'preferred_days'), ''),
    nullif(btrim(p_application->>'state'), ''),
    'inactive',
    false
  )
  returning matric_number into v_matric;

  return v_matric;
end;
$function$;

revoke all on function public.register_student_application(jsonb)
  from public, anon, authenticated;
grant execute on function public.register_student_application(jsonb)
  to anon, authenticated;

drop policy if exists students_insert_public on public.students;
drop policy if exists students_insert_staff on public.students;
create policy students_insert_staff
  on public.students
  for insert to authenticated
  with check (
    public.is_admin()
    or public.get_my_role() in ('registrar', 'h_o_d')
  );

revoke insert on table public.students from anon;
