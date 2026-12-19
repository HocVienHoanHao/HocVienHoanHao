import Link from "next/link";
import { redirect } from "next/navigation";
import { asUser } from "@/lib/db";
import { WEEKDAY_VN, fmtDate, fmtDateTime, todayVn } from "@/lib/format";
import { RED_THRESHOLD, remainingLabel, renewalBoard, sortRenewal, type RenewalRow } from "@/lib/renewal";
import { isStaff, requireViewer } from "@/lib/session";
import { bumpClassAction, saveRenewalAction } from "@/lib/actions/renewal";
import { StaffShell } from "@/components/StaffShell";
import { EmptyState, Flash } from "@/components/ui";

export const dynamic = "force-dynamic";

const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

function EndDate({ r }: { r: RenewalRow }) {
  if (r.expected_end_source === "MANUAL") return <span>{fmtDate(r.expected_end_date)}</span>;
  if (r.expected_end_source === "SCHEDULE") return <span>{fmtDate(r.expected_end_date)} <span className="text-xs text-blue-700">(theo lịch)</span></span>;
  if (r.expected_end_source === "INSUFFICIENT_SCHEDULE") return <span className="text-xs text-slate-500">Chưa đủ lịch để dự báo</span>;
  return <span className="text-slate-400">—</span>;
}

export default async function RenewalsPage({ searchParams }: {
  searchParams: Promise<{ branch?: string; class?: string; only?: string; ok?: string; err?: string }>;
}) {
  const viewer = await requireViewer();
  if (!isStaff(viewer)) redirect("/");
  const sp = await searchParams;
  const branchId = uuid(sp.branch), classId = uuid(sp.class), onlyRed = sp.only === "red";

  const { branches, classes, rows } = await asUser(viewer.id, async (tx) => ({
    branches: await tx<{ id: string; code: string; name: string }[]>`select b.id, b.code, b.name from branches b where b.status = 'ACTIVE'
      and (app.is_super_admin() or exists (select 1 from branch_memberships m where m.user_id = auth.uid() and m.active and m.branch_id = b.id))
      order by b.code`,
    classes: await tx<{ id: string; name: string; code: string; branch_id: string }[]>`select c.id, c.name, b.code, c.branch_id
      from classes c join branches b on b.id = c.branch_id join courses co on co.id = c.course_id
      where (${branchId}::uuid is null or c.branch_id = ${branchId}::uuid) and app.staff_can_view_class(c.id)
      order by b.code, co.start_date desc nulls last, c.name`,
    rows: await renewalBoard(tx, { branchId, classId }),
  }));

  const sorted = sortRenewal(rows);
  const red = sorted.filter((r) => r.alert === "RED");
  const noData = sorted.filter((r) => r.alert === "NO_DATA").length;
  const shown = onlyRed ? red : sorted;
  const qs = new URLSearchParams({ ...(branchId ? { branch: branchId } : {}), ...(classId ? { class: classId } : {}), ...(onlyRed ? { only: "red" } : {}) });
  const back = `/admin/renewals${qs.size ? `?${qs}` : ""}`;
  // lớp có học viên đang học mà người xem là quản lý -> hiện nút +1 buổi
  const bumpable = classes.filter((c) => (!classId || c.id === classId) && rows.some((r) => r.class_id === c.id && r.can_edit));
  const today = todayVn();
  const todayDow = ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

  return (
    <StaffShell viewer={viewer}>
      <h1 className="mb-1 text-xl font-bold text-navy">Sắp hết buổi · báo phụ huynh</h1>
      <p className="mb-3 text-sm text-slate-500">
        Còn lại = số buổi đăng ký (gói + bảo lưu khóa trước) − số buổi học hiện tại. Còn <b className="text-rose-700">{RED_THRESHOLD} buổi trở xuống</b> thì báo
        <b className="text-rose-700"> ĐỎ</b> để báo phụ huynh và thu học phí khóa tiếp theo.
      </p>
      <Flash ok={sp.ok} err={sp.err} />

      <form method="get" className="card mb-3 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1"><span className="label">Chi nhánh</span>
          <select name="branch" defaultValue={branchId ?? ""} className="input">
            <option value="">Toàn hệ thống</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
          </select></label>
        <label className="flex flex-col gap-1"><span className="label">Lớp</span>
          <select name="class" defaultValue={classId ?? ""} className="input">
            <option value="">Tất cả lớp</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
          </select></label>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="only" value="red" defaultChecked={onlyRed} /> Chỉ hiện học viên báo đỏ</label>
        <button className="btn">Xem</button>
      </form>

      <section className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-3" aria-label="Tóm tắt">
        <div className="card ring-2 ring-rose-300"><div className="label">Báo đỏ (còn ≤ {RED_THRESHOLD} buổi)</div><div className="mt-1 text-3xl font-extrabold text-rose-700">{red.length}</div></div>
        <div className="card"><div className="label">Đang học</div><div className="mt-1 text-2xl font-bold text-navy">{rows.length}</div></div>
        <div className="card"><div className="label">Chưa nhập số buổi hiện tại</div><div className="mt-1 text-2xl font-bold text-slate-600">{noData}</div></div>
      </section>

      {bumpable.length > 0 && (
        <section className="card mb-3">
          <h2 className="font-semibold text-navy">Sau buổi tập hôm nay ({WEEKDAY_VN[todayDow]}, {fmtDate(today)})</h2>
          <p className="mb-2 text-xs text-slate-500">Bấm “+1 buổi” cho lớp vừa tập: cả lớp được cộng 1 buổi (vắng vẫn trừ buổi theo chính sách). Tự bỏ qua học viên chưa tới ngày bắt đầu,
            học gói 1–2 buổi/tuần không học thứ này, hoặc nghỉ có phép “không trừ buổi”. Bấm nhầm thì “Hoàn tác −1”.</p>
          <div className="flex flex-wrap gap-2">
            {bumpable.map((c) => (
              <div key={c.id} className="flex items-center gap-1 rounded-lg p-1.5 ring-1 ring-slate-200">
                <span className="px-1 text-sm font-medium">{c.code} · {c.name}</span>
                <form action={bumpClassAction}>
                  <input type="hidden" name="class" value={c.id} /><input type="hidden" name="class_name" value={c.name} />
                  <input type="hidden" name="back" value={back} /><input type="hidden" name="delta" value="1" />
                  <button className="btn py-1">+1 buổi</button>
                </form>
                <form action={bumpClassAction}>
                  <input type="hidden" name="class" value={c.id} /><input type="hidden" name="class_name" value={c.name} />
                  <input type="hidden" name="back" value={back} /><input type="hidden" name="delta" value="-1" />
                  <button className="btn-ghost py-1 text-xs">Hoàn tác −1</button>
                </form>
              </div>
            ))}
          </div>
        </section>
      )}

      {shown.length === 0 ? <EmptyState title={onlyRed ? "Không có học viên nào báo đỏ" : "Chưa có học viên đang học"} /> : (
        <div className="card overflow-x-auto p-0">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50">
              <tr><th></th><th>Học viên</th><th>Lớp · gói</th><th>Buổi đăng ký</th><th>Buổi học hiện tại</th><th>Còn lại</th>
                <th>Dự kiến kết thúc khóa đăng ký</th><th>Phụ huynh</th><th>Cập nhật</th></tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const isRed = r.alert === "RED";
                return (
                  <tr key={r.enrollment_id} className={`border-t align-top ${isRed ? "border-rose-200 bg-rose-50" : "border-slate-100"}`}>
                    <td>{isRed
                      ? <span className="inline-flex rounded-full bg-rose-600 px-2 py-0.5 text-xs font-bold text-white" title="Báo phụ huynh, thu học phí khóa tiếp theo">ĐỎ</span>
                      : r.alert === "NO_DATA" ? <span className="text-xs text-slate-400">chưa nhập</span> : null}</td>
                    <td><Link className="font-medium hover:text-brand hover:underline" href={`/admin/students/${r.student_id}`}>{r.student_name}</Link>
                      <div className="font-mono text-xs text-slate-500">{r.student_code}</div></td>
                    <td>{r.class_name}<div className="text-xs text-slate-500">{r.plan_name ?? "—"} · từ {fmtDate(r.start_date)}
                      {r.schedule_weekdays?.length ? ` · ${r.schedule_weekdays.map((d) => WEEKDAY_VN[d]).join("-")}` : ""}</div></td>
                    <td>{r.registered_sessions ?? "Theo lượt"}{r.carryover_sessions > 0 && <div className="text-xs text-slate-500">gồm {r.carryover_sessions} bảo lưu</div>}</td>
                    <td>{r.sessions_done ?? "—"}{r.sessions_done_source === "ATTENDANCE" && <div className="text-xs text-slate-500">theo điểm danh</div>}</td>
                    <td className={isRed ? "font-bold text-rose-700" : "font-semibold"}>{remainingLabel(r)}</td>
                    <td><EndDate r={r} /></td>
                    <td>{r.guardian_phone
                      ? <><div>{r.guardian_name}</div><a className="text-brand hover:underline" href={`tel:${r.guardian_phone}`}>{r.guardian_phone}</a>
                        {r.guardian_zalo && <span className="ml-1 rounded bg-blue-50 px-1.5 text-xs text-blue-700 ring-1 ring-blue-200">Zalo</span>}</>
                      : <span className="text-xs text-slate-400">—</span>}</td>
                    <td>{r.can_edit ? (
                      <details open={r.alert === "NO_DATA"}>
                      <summary className="cursor-pointer text-sm text-brand">Sửa</summary>
                      <form action={saveRenewalAction} className="mt-1 flex flex-col gap-1">
                        <input type="hidden" name="enrollment" value={r.enrollment_id} /><input type="hidden" name="back" value={back} />
                        <label className="flex flex-col"><span className="text-[11px] text-slate-500">Buổi hiện tại</span>
                          <input type="number" name="sessions_done" min={0} max={1000} defaultValue={r.sessions_done_manual ?? ""} className="input w-24 py-1" /></label>
                        <label className="flex flex-col"><span className="text-[11px] text-slate-500">Dự kiến kết thúc</span>
                          <input type="date" name="expected_end" defaultValue={r.expected_end_manual ?? ""} className="input w-36 py-1" /></label>
                        <button className="btn-ghost py-1">Lưu</button>
                      </form></details>) : <span className="text-xs text-slate-400">Chỉ xem</span>}
                      {r.sessions_done_updated_at && <div className="mt-0.5 text-[11px] text-slate-400">Sửa số buổi: {fmtDateTime(r.sessions_done_updated_at)}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </StaffShell>
  );
}
