-- Practice quiz data access is bound to the custom student session.
-- Guest quiz play remains local-only. Shared challenges use narrow RPCs.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated;

create or replace function private.current_student_matric_from_request()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_headers jsonb;
  v_token text;
  v_matric text;
begin
  v_headers := coalesce(
    nullif(current_setting('request.headers', true), '')::jsonb,
    '{}'::jsonb
  );
  v_token := v_headers ->> 'x-student-session';

  if v_token is null or length(v_token) < 40 then
    return null;
  end if;

  select s.matric_number
    into v_matric
  from public.verify_student_session(v_token) s
  where lower(coalesce(s.account_status, '')) = 'active'
  limit 1;

  return v_matric;
exception
  when others then
    return null;
end;
$function$;

revoke all on function private.current_student_matric_from_request()
  from public;
grant execute on function private.current_student_matric_from_request()
  to anon, authenticated;

-- Replace broad/anonymous table policies with own-student session policies.
do $block$
declare
  v_policy record;
begin
  for v_policy in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('quiz_players', 'quiz_scores', 'quiz_challenges', 'student_rewards')
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      v_policy.policyname, v_policy.schemaname, v_policy.tablename
    );
  end loop;
end;
$block$;

alter table public.quiz_players enable row level security;
alter table public.quiz_scores enable row level security;
alter table public.quiz_challenges enable row level security;
alter table public.student_rewards enable row level security;

revoke all privileges on table public.quiz_players
  from public, anon, authenticated;
revoke all privileges on table public.quiz_scores
  from public, anon, authenticated;
revoke all privileges on table public.quiz_challenges
  from public, anon, authenticated;
revoke all privileges on table public.student_rewards
  from public, anon, authenticated;

grant select on table public.quiz_players to anon, authenticated;
revoke insert, update on table public.quiz_players from anon, authenticated;
do $player_columns$
declare
  v_column record;
begin
  for v_column in
    select column_name
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'quiz_players'
      and column_name <> 'star_points'
  loop
    execute format(
      'grant insert (%1$I), update (%1$I) on table public.quiz_players to anon, authenticated',
      v_column.column_name
    );
  end loop;
end;
$player_columns$;
grant select, insert on table public.quiz_scores to anon, authenticated;
grant select on table public.student_rewards to anon, authenticated;
do $reward_columns$
declare
  v_column record;
begin
  for v_column in
    select column_name
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'student_rewards'
      and column_name not in ('approved_by', 'approved_at')
  loop
    execute format(
      'grant insert (%I) on table public.student_rewards to anon, authenticated',
      v_column.column_name
    );
  end loop;
end;
$reward_columns$;
grant update (status, claimed_at) on table public.student_rewards to anon, authenticated;

create policy quiz_players_select_own_session
on public.quiz_players for select to anon, authenticated
using (matric_number = private.current_student_matric_from_request());

create policy quiz_players_insert_own_session
on public.quiz_players for insert to anon, authenticated
with check (matric_number = private.current_student_matric_from_request());

create policy quiz_players_update_own_session
on public.quiz_players for update to anon, authenticated
using (matric_number = private.current_student_matric_from_request())
with check (matric_number = private.current_student_matric_from_request());

create policy quiz_scores_select_own_session
on public.quiz_scores for select to anon, authenticated
using (matric_number = private.current_student_matric_from_request());

create policy quiz_scores_insert_own_session
on public.quiz_scores for insert to anon, authenticated
with check (matric_number = private.current_student_matric_from_request());

create policy student_rewards_select_own_session
on public.student_rewards for select to anon, authenticated
using (matric_number = private.current_student_matric_from_request());

create policy student_rewards_insert_own_session
on public.student_rewards for insert to anon, authenticated
with check (
  matric_number = private.current_student_matric_from_request()
  and status in ('unclaimed', 'approved')
  and (
    reward_type = 'title'
    or (reward_type = 'discount' and reward_value in ('100', '300', '500'))
  )
);

create policy student_rewards_claim_own_session
on public.student_rewards for update to anon, authenticated
using (
  matric_number = private.current_student_matric_from_request()
  and status = 'unclaimed'
)
with check (
  matric_number = private.current_student_matric_from_request()
  and status = 'pending'
  and claimed_at is not null
);

-- Star-point changes must use the same verified student identity as the
-- quiz data tables, rather than trusting a caller-supplied matric number.
create or replace function public.update_star_points(
  p_matric_number text,
  p_amount integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_matric text;
  v_new_balance integer;
begin
  v_matric := private.current_student_matric_from_request();

  if v_matric is null or v_matric <> p_matric_number then
    raise exception 'Invalid student session';
  end if;

  if p_amount is null or p_amount = 0 or abs(p_amount) > 10000 then
    raise exception 'Invalid Star Point amount';
  end if;

  update public.quiz_players qp
    set star_points = coalesce(qp.star_points, 0) + p_amount,
        updated_at = now()
  where qp.matric_number = v_matric
    and coalesce(qp.star_points, 0) + p_amount >= 0
  returning qp.star_points into v_new_balance;

  if v_new_balance is null then
    raise exception 'Unable to update Star Points';
  end if;

  return v_new_balance;
end;
$function$;

revoke all on function public.update_star_points(text, integer)
  from public, anon, authenticated;
grant execute on function public.update_star_points(text, integer)
  to anon, authenticated;

-- Public challenge lookup returns only display-safe fields. Matric numbers
-- are never exposed to an unauthenticated challenge-link visitor.
create or replace function public.get_quiz_challenge(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'id', c.id,
    'quiz_id', c.quiz_id,
    'difficulty_id', c.difficulty_id,
    'stage_id', c.stage_id,
    'challenger_name', c.challenger_name,
    'challenger_score', c.challenger_score,
    'challenger_total', c.challenger_total,
    'opponent_name', c.opponent_name,
    'opponent_score', c.opponent_score,
    'opponent_total', c.opponent_total,
    'status', c.status,
    'created_at', c.created_at,
    'completed_at', c.completed_at
  )
  from public.quiz_challenges c
  where c.id = p_id;
$function$;

create or replace function public.create_quiz_challenge(
  p_quiz_id text,
  p_difficulty_id text,
  p_stage_id text,
  p_challenger_name text,
  p_challenger_score integer,
  p_challenger_total integer,
  p_student_token text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_id uuid;
begin
  if nullif(btrim(p_quiz_id), '') is null
     or nullif(btrim(p_difficulty_id), '') is null
     or nullif(btrim(p_stage_id), '') is null
     or nullif(btrim(p_challenger_name), '') is null
     or length(p_challenger_name) > 80
     or p_challenger_total is null
     or p_challenger_total < 1
     or p_challenger_total > 100
     or p_challenger_score is null
     or p_challenger_score < 0
     or p_challenger_score > p_challenger_total then
    raise exception 'Invalid quiz challenge';
  end if;

  if p_student_token is not null then
    select *
      into v_student
    from public.verify_student_session(p_student_token)
    where lower(coalesce(account_status, '')) = 'active'
    limit 1;

    if not found then
      raise exception 'Invalid student session';
    end if;
  end if;

  insert into public.quiz_challenges (
    quiz_id, difficulty_id, stage_id,
    challenger_matric, challenger_name,
    challenger_score, challenger_total
  )
  values (
    btrim(p_quiz_id), btrim(p_difficulty_id), btrim(p_stage_id),
    case when p_student_token is null then null else v_student.matric_number end,
    left(btrim(p_challenger_name), 80),
    p_challenger_score, p_challenger_total
  )
  returning id into v_id;

  return v_id;
end;
$function$;

create or replace function public.complete_quiz_challenge(
  p_id uuid,
  p_opponent_name text,
  p_opponent_score integer,
  p_opponent_total integer,
  p_student_token text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_updated integer;
begin
  if p_id is null
     or nullif(btrim(p_opponent_name), '') is null
     or length(p_opponent_name) > 80
     or p_opponent_total is null
     or p_opponent_total < 1
     or p_opponent_total > 100
     or p_opponent_score is null
     or p_opponent_score < 0
     or p_opponent_score > p_opponent_total then
    return false;
  end if;

  if p_student_token is not null then
    select *
      into v_student
    from public.verify_student_session(p_student_token)
    where lower(coalesce(account_status, '')) = 'active'
    limit 1;

    if not found then
      return false;
    end if;
  end if;

  update public.quiz_challenges c
    set opponent_matric = case
          when p_student_token is null then null
          else v_student.matric_number
        end,
        opponent_name = left(btrim(p_opponent_name), 80),
        opponent_score = p_opponent_score,
        opponent_total = p_opponent_total,
        status = 'completed',
        completed_at = now()
  where c.id = p_id
    and c.status = 'pending';

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$function$;

revoke all on function public.get_quiz_challenge(uuid) from public;
revoke all on function public.create_quiz_challenge(text, text, text, text, integer, integer, text)
  from public;
revoke all on function public.complete_quiz_challenge(uuid, text, integer, integer, text)
  from public;

grant execute on function public.get_quiz_challenge(uuid) to anon, authenticated;
grant execute on function public.create_quiz_challenge(text, text, text, text, integer, integer, text)
  to anon, authenticated;
grant execute on function public.complete_quiz_challenge(uuid, text, integer, integer, text)
  to anon, authenticated;

-- Return a small, display-safe leaderboard aggregate. Students no longer
-- need table-wide SELECT access to other students' attempt rows.
create or replace function public.get_student_quiz_leaderboard(
  p_student_token text,
  p_quiz_id text,
  p_filter_batch boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_student record;
  v_batch text;
  v_level text;
  v_result jsonb;
begin
  select *
    into v_student
  from public.verify_student_session(p_student_token)
  where lower(coalesce(account_status, '')) = 'active'
  limit 1;

  if not found then
    return '[]'::jsonb;
  end if;

  select qp.batch, qp.level_arabic
    into v_batch, v_level
  from public.quiz_players qp
  where qp.matric_number = v_student.matric_number;

  with totals as (
    select
      qs.matric_number,
      sum(coalesce(qs.xp_gained, 0))::integer as xp,
      count(*)::integer as quizzes,
      sum(coalesce(qs.score, 0))::integer as correct,
      sum(coalesce(qs.total_questions, 0))::integer as questions,
      max(coalesce(qs.best_streak, 0))::integer as streak
    from public.quiz_scores qs
    where qs.quiz_id = p_quiz_id
      and qs.difficulty_id not in ('daily', 'endless')
    group by qs.matric_number
  ),
  entries as (
    select
      t.matric_number,
      coalesce(qp.full_name, t.matric_number) as display_name,
      t.xp, t.quizzes, t.correct, t.questions, t.streak
    from totals t
    left join public.quiz_players qp on qp.matric_number = t.matric_number
    where not coalesce(p_filter_batch, false)
       or v_batch is null
       or v_level is null
       or (qp.batch = v_batch and qp.level_arabic = v_level)
    order by t.xp desc, t.matric_number
    limit 20
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'rank', ranked.rank,
        'name', ranked.display_name,
        'matric', ranked.matric_number,
        'xp', ranked.xp,
        'level', floor((sqrt(1 + (8.0 * greatest(ranked.xp, 0) / 200.0)) - 1) / 2) + 1,
        'quizzes', ranked.quizzes,
        'streak', ranked.streak,
        'avatar_index', mod(length(coalesce(ranked.matric_number, '')), 8),
        'isYou', ranked.matric_number = v_student.matric_number
      )
      order by ranked.rank
    ),
    '[]'::jsonb
  )
  into v_result
  from (
    select row_number() over (order by e.xp desc, e.matric_number) as rank, e.*
    from entries e
  ) ranked;

  return v_result;
end;
$function$;

revoke all on function public.get_student_quiz_leaderboard(text, text, boolean)
  from public;
grant execute on function public.get_student_quiz_leaderboard(text, text, boolean)
  to anon, authenticated;
