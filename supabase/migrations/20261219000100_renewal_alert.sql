-- Báo đỏ sắp hết buổi để báo phụ huynh và thu học phí khóa tiếp theo.
-- Mỗi đăng ký có thêm 2 trường quản lý nhập/cập nhật:
--   * expected_end_date   : thời gian dự kiến kết thúc khóa đăng ký (nhập tay)
--   * sessions_done_manual: số buổi học hiện tại của khóa (đã học/đã trừ), nhập tay hoặc "+1 buổi" cho cả lớp
-- Còn lại = số buổi đăng ký (gói + bảo lưu khóa trước) - số buổi hiện tại. Còn <= 2 buổi -> ĐỎ.
-- Khi chưa nhập số buổi hiện tại mà sổ buổi học đã có lượt trừ, dùng số đã trừ trong sổ.
-- Ngày dự kiến khi chưa nhập tay: buổi thứ <còn lại> trong lịch buổi đã tạo; thiếu lịch -> không bịa ngày.

alter table public.enrollments
  add column expected_end_date date,
  add column sessions_done_manual int check (sessions_done_manual between 0 and 1000),
  add column sessions_done_updated_at timestamptz,
  add column sessions_done_updated_by uuid references public.profiles(id);

-- ---------------------------------------------------------------- tính cho 1 đăng ký
create or replace function app.renewal_info(p_enrollment uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  e enrollments; v_today date := app.vn_today(); v_carry int; v_registered int; v_ledger int; v_has_ledger boolean;
  v_done int; v_source text; v_remaining int; v_alert text; v_fut date; v_end date; v_end_source text;
begin
  select * into e from enrollments where id = p_enrollment;
  select coalesce(sum(en.quota), 0)::int into v_carry from entitlements en where en.enrollment_id = e.id and en.source = 'CARRYOVER';
  v_registered := case when e.snapshot_quota is null then null else e.snapshot_quota + v_carry end;

  select coalesce(-sum(l.signed_delta) filter (where l.event_type in ('CONSUME','REVERSAL')), 0)::int,
         count(*) filter (where l.event_type = 'CONSUME') > 0
    into v_ledger, v_has_ledger
  from session_ledger l where l.enrollment_id = e.id and l.effective_date <= v_today;

  if e.sessions_done_manual is not null then v_done := e.sessions_done_manual; v_source := 'MANUAL';
  elsif v_has_ledger then v_done := v_ledger; v_source := 'ATTENDANCE';
  else v_done := null; v_source := null; end if;

  v_remaining := case when v_registered is null or v_done is null then null else v_registered - v_done end;
  v_alert := case when v_registered is null then 'NO_QUOTA'
                  when v_done is null then 'NO_DATA'
                  when v_remaining <= 2 then 'RED'
                  else 'OK' end;

  if e.expected_end_date is not null then
    v_end := e.expected_end_date; v_end_source := 'MANUAL';
  elsif v_remaining is not null and v_remaining > 0 then
    select f.session_date into v_fut
    from (select fs.session_date, row_number() over () n
          from app.future_sessions(e.class_id, v_today, e.schedule_weekdays, e.start_date, null) fs
          where not exists (select 1 from student_leaves sl where sl.student_id = e.student_id and sl.status = 'APPROVED'
                            and not sl.charge and fs.session_date between sl.from_date and sl.to_date)) f
    where f.n = v_remaining;
    if v_fut is not null then v_end := v_fut; v_end_source := 'SCHEDULE';
    else v_end_source := 'INSUFFICIENT_SCHEDULE'; end if;
  end if;

  return jsonb_build_object(
    'registered_sessions', v_registered, 'package_sessions', e.snapshot_quota, 'carryover_sessions', v_carry,
    'sessions_done', v_done, 'sessions_done_source', v_source,
    'sessions_done_manual', e.sessions_done_manual, 'sessions_done_updated_at', e.sessions_done_updated_at,
    'remaining_sessions', v_remaining, 'alert', v_alert,
    'expected_end_date', v_end, 'expected_end_source', v_end_source, 'expected_end_manual', e.expected_end_date);
end $$;
revoke execute on function app.renewal_info(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- bảng báo đỏ (nhân sự)
create or replace function public.renewal_board(p_branch_id uuid default null, p_class_id uuid default null)
returns setof jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
      'enrollment_id', e.id, 'student_id', s.id, 'student_code', s.student_code, 'student_name', s.full_name,
      'branch_id', e.branch_id, 'class_id', c.id, 'class_name', c.name, 'course_name', co.name,
      'plan_name', p.name, 'start_date', e.start_date, 'schedule_weekdays', e.schedule_weekdays,
      'can_edit', app.has_branch_role(e.branch_id, '{BRANCH_MANAGER}'),
      'guardian_name', case when app.has_branch_role(e.branch_id, '{BRANCH_MANAGER,CARE_STAFF,ACCOUNTANT}') then g.full_name end,
      'guardian_phone', case when app.has_branch_role(e.branch_id, '{BRANCH_MANAGER,CARE_STAFF,ACCOUNTANT}') then g.phone end,
      'guardian_zalo', case when app.has_branch_role(e.branch_id, '{BRANCH_MANAGER,CARE_STAFF,ACCOUNTANT}') then g.phone_has_zalo end
    ) || app.renewal_info(e.id)
  from enrollments e
  join students s on s.id = e.student_id
  join classes c on c.id = e.class_id
  join courses co on co.id = e.course_id
  left join plans p on p.id = e.plan_id
  left join lateral (select g.full_name, g.phone, g.phone_has_zalo from guardian_students gs join guardians g on g.id = gs.guardian_id
                     where gs.student_id = s.id order by (g.phone is null), gs.created_at limit 1) g on true
  where e.status = 'CONFIRMED'
    and (p_branch_id is null or e.branch_id = p_branch_id)
    and (p_class_id is null or e.class_id = p_class_id)
    and app.staff_can_view_class(e.class_id)
  order by s.full_name, e.start_date
$$;

-- thông tin cho 1 đăng ký (hồ sơ học viên)
create or replace function public.enrollment_renewal(p_enrollment uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_class uuid;
begin
  select class_id into v_class from enrollments where id = p_enrollment;
  if v_class is null or not app.staff_can_view_class(v_class) then perform app.forbid(); end if;
  return app.renewal_info(p_enrollment);
end $$;

-- ---------------------------------------------------------------- cập nhật tay (quản lý chi nhánh)
create or replace function public.set_enrollment_renewal(p_enrollment uuid, p_sessions_done int, p_expected_end date)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare e enrollments;
begin
  select * into e from enrollments where id = p_enrollment for update;
  if not found or not app.has_branch_role(e.branch_id, '{BRANCH_MANAGER}') then perform app.forbid(); end if;
  if p_sessions_done is not null and (p_sessions_done < 0 or p_sessions_done > 1000) then
    raise exception 'Số buổi học hiện tại không hợp lệ';
  end if;
  if p_expected_end is not null and p_expected_end < e.start_date then
    raise exception 'Ngày dự kiến kết thúc phải sau ngày bắt đầu học (%)', to_char(e.start_date, 'DD/MM/YYYY');
  end if;
  update enrollments set
    sessions_done_manual = p_sessions_done,
    sessions_done_updated_at = case when p_sessions_done is distinct from e.sessions_done_manual then now() else sessions_done_updated_at end,
    sessions_done_updated_by = case when p_sessions_done is distinct from e.sessions_done_manual then auth.uid() else sessions_done_updated_by end,
    expected_end_date = p_expected_end, updated_at = now()
  where id = e.id;
  perform app.audit('UPDATE', 'enrollment_renewal', e.id, e.branch_id, jsonb_strip_nulls(jsonb_build_object(
    'sessions_done', case when p_sessions_done is distinct from e.sessions_done_manual then jsonb_build_array(e.sessions_done_manual, p_sessions_done) end,
    'expected_end_date', case when p_expected_end is distinct from e.expected_end_date then jsonb_build_array(e.expected_end_date, p_expected_end) end)));
end $$;

-- ---------------------------------------------------------------- +1 / -1 buổi cho cả lớp sau buổi tập
-- Theo chính sách: vắng vẫn trừ buổi, nên cả lớp cùng +1. Bỏ qua: đăng ký chưa tới ngày bắt đầu,
-- học viên gói 1-2 buổi/tuần không học thứ hôm nay, học viên nghỉ có phép "không trừ buổi" hôm nay.
create or replace function public.bump_class_sessions(p_class uuid, p_delta int default 1)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare c classes; v_today date := app.vn_today(); v_count int;
begin
  select * into c from classes where id = p_class;
  if not found or not app.has_branch_role(c.branch_id, '{BRANCH_MANAGER}') then perform app.forbid(); end if;
  if p_delta not in (1, -1) then raise exception 'Chỉ được cộng hoặc trừ 1 buổi mỗi lần'; end if;
  with t as (
    select e.id, coalesce(e.sessions_done_manual, (app.renewal_info(e.id) ->> 'sessions_done')::int, 0) cur
    from enrollments e
    where e.class_id = p_class and e.status = 'CONFIRMED' and e.start_date <= v_today
      and (e.schedule_weekdays is null or extract(isodow from v_today)::int = any(e.schedule_weekdays))
      and not exists (select 1 from student_leaves sl where sl.student_id = e.student_id and sl.status = 'APPROVED'
                      and not sl.charge and v_today between sl.from_date and sl.to_date)
    for update of e
  )
  update enrollments e set sessions_done_manual = greatest(t.cur + p_delta, 0),
    sessions_done_updated_at = now(), sessions_done_updated_by = auth.uid(), updated_at = now()
  from t where e.id = t.id;
  get diagnostics v_count = row_count;
  perform app.audit('BUMP_SESSIONS', 'class', c.id, c.branch_id, jsonb_build_object('delta', p_delta, 'enrollments', v_count, 'date', v_today));
  return v_count;
end $$;

revoke execute on function public.renewal_board(uuid, uuid), public.enrollment_renewal(uuid),
  public.set_enrollment_renewal(uuid, int, date), public.bump_class_sessions(uuid, int) from public, anon;
grant execute on function public.renewal_board(uuid, uuid), public.enrollment_renewal(uuid),
  public.set_enrollment_renewal(uuid, int, date), public.bump_class_sessions(uuid, int) to authenticated;
