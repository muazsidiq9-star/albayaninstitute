-- Public payment form endpoints. These reveal only the matching student's
-- payment form details and accept pending payment submissions. They cannot
-- mark a payment as paid or overwrite a confirmed payment.

create or replace function public.lookup_student_for_payment(p_email text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'matric_number', s.matric_number,
    'fullname', s.fullname,
    'email', s.email,
    'country', s.country,
    'plan_type', s.plan_type,
    'level_arabic', s.level_arabic,
    'batch', s.batch
  )
  from public.students s
  where lower(s.email) = lower(btrim(p_email))
    and coalesce(s.deleted, false) = false
  limit 1;
$function$;

revoke all on function public.lookup_student_for_payment(text)
  from public, anon, authenticated;
grant execute on function public.lookup_student_for_payment(text)
  to anon, authenticated;

create or replace function public.get_student_existing_payment(
  p_email text,
  p_month text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_payment record;
begin
  select s.matric_number, s.fullname, s.email, s.country,
         s.plan_type, s.level_arabic, s.batch
    into v_student
  from public.students s
  where lower(s.email) = lower(btrim(p_email))
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_student.matric_number is null then
    return null;
  end if;

  select p.id, p.amount, p.currency, p.month, p.status,
         p.payment_method, p.payment_date, p.receipt_url, p.created_at
    into v_payment
  from public.payments p
  where p.matric_number = v_student.matric_number
    and p.month = btrim(p_month)
    and coalesce(p.deleted, false) = false
  limit 1;

  return jsonb_build_object(
    'student', jsonb_build_object(
      'matric_number', v_student.matric_number,
      'fullname', v_student.fullname,
      'email', v_student.email,
      'country', v_student.country,
      'plan_type', v_student.plan_type,
      'level_arabic', v_student.level_arabic,
      'batch', v_student.batch
    ),
    'payment', case when v_payment.id is null then null else jsonb_build_object(
      'id', v_payment.id,
      'amount', v_payment.amount,
      'currency', v_payment.currency,
      'month', v_payment.month,
      'status', v_payment.status,
      'payment_method', v_payment.payment_method,
      'payment_date', v_payment.payment_date,
      'receipt_url', v_payment.receipt_url,
      'created_at', v_payment.created_at
    ) end
  );
end;
$function$;

revoke all on function public.get_student_existing_payment(text, text)
  from public, anon, authenticated;
grant execute on function public.get_student_existing_payment(text, text)
  to anon, authenticated;

create or replace function public.submit_student_payment(
  p_email text,
  p_month text,
  p_payment_method text,
  p_amount numeric,
  p_currency text,
  p_payment_date date default null,
  p_receipt_url text default null,
  p_remove_existing_receipt boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_existing record;
  v_receipt_url text;
  v_payment_id uuid;
  v_receipt_prefix constant text :=
    'https://cjrpjekmqrckozrbtwps.supabase.co/storage/v1/object/public/payment_receipts/';
begin
  if p_email is null or p_month is null
     or length(btrim(p_month)) > 40
     or p_payment_method is null or length(btrim(p_payment_method)) < 2
     or length(btrim(p_payment_method)) > 80
     or p_amount is null or p_amount <= 0 or p_amount > 10000000
     or p_currency is null
     or p_currency not in ('NGN', 'GHS', 'SLE', 'USD') then
    raise exception 'Please provide valid payment details.';
  end if;

  select s.matric_number, s.fullname, s.email, s.country,
         s.plan_type, s.level_arabic, s.batch
    into v_student
  from public.students s
  where lower(s.email) = lower(btrim(p_email))
    and coalesce(s.deleted, false) = false
  limit 1;

  if v_student.matric_number is null then
    raise exception 'No student record matches this email address.';
  end if;

  select p.id, p.status, p.receipt_url
    into v_existing
  from public.payments p
  where p.matric_number = v_student.matric_number
    and p.month = btrim(p_month)
    and coalesce(p.deleted, false) = false
  for update;

  if v_existing.id is not null and lower(coalesce(v_existing.status, '')) = 'paid' then
    raise exception 'This month is already confirmed as paid and cannot be edited.';
  end if;

  if p_receipt_url is not null then
    if left(p_receipt_url, length(v_receipt_prefix)) <> v_receipt_prefix
       or length(p_receipt_url) > 1200 then
      raise exception 'The uploaded receipt reference is invalid.';
    end if;
    v_receipt_url := p_receipt_url;
  elsif p_remove_existing_receipt then
    v_receipt_url := null;
  else
    v_receipt_url := v_existing.receipt_url;
  end if;

  if v_existing.id is not null then
    update public.payments
    set payer_name = v_student.fullname,
        payer_email = v_student.email,
        country = v_student.country,
        plan_type = v_student.plan_type,
        level_arabic = v_student.level_arabic,
        batch = v_student.batch,
        payment_method = btrim(p_payment_method),
        amount = p_amount,
        currency = p_currency,
        payment_date = p_payment_date,
        receipt_url = v_receipt_url,
        status = 'pending',
        last_edited_by = v_student.email,
        updated_at = now()
    where id = v_existing.id
    returning id into v_payment_id;
  else
    insert into public.payments (
      matric_number, payer_name, payer_email, country, plan_type,
      level_arabic, batch, payment_method, amount, currency,
      payment_date, month, receipt_url, status, last_edited_by
    )
    values (
      v_student.matric_number, v_student.fullname, v_student.email,
      v_student.country, v_student.plan_type, v_student.level_arabic,
      v_student.batch, btrim(p_payment_method), p_amount, p_currency,
      p_payment_date, btrim(p_month), v_receipt_url, 'pending',
      v_student.email
    )
    returning id into v_payment_id;
  end if;

  return v_payment_id;
end;
$function$;

revoke all on function public.submit_student_payment(text, text, text, numeric, text, date, text, boolean)
  from public, anon, authenticated;
grant execute on function public.submit_student_payment(text, text, text, numeric, text, date, text, boolean)
  to anon, authenticated;

drop policy if exists payments_select_public on public.payments;
drop policy if exists payments_insert_public on public.payments;
drop policy if exists payments_update_pending_anon on public.payments;

create policy payments_select_staff
  on public.payments
  for select to authenticated
  using (public.is_admin() or public.get_my_role() in ('bursar', 'registrar'));

create policy payments_insert_staff
  on public.payments
  for insert to authenticated
  with check (public.is_admin() or public.get_my_role() in ('bursar', 'registrar'));

revoke all on table public.payments from anon;

drop policy if exists "Students read fee status" on public.student_fee_status;
create policy student_fee_status_select_staff
  on public.student_fee_status
  for select to authenticated
  using (
    public.is_admin()
    or public.get_my_role() in ('bursar', 'registrar')
  );
revoke select on table public.student_fee_status from anon;
