/** Báo đỏ sắp hết buổi: số buổi hiện tại, ngày dự kiến kết thúc, +1 buổi cho cả lớp (RPC renewal_board, set_enrollment_renewal, bump_class_sessions). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, createTestDb, rpc, setClock, type Sql } from "./harness";
import { ID, addSessions, addStudent, enroll, seedBase } from "./fixtures";

const M = ID.user.managerQN;
let sql: Sql; let drop: () => Promise<void>;

type Row = { enrollment_id: string; registered_sessions: number | null; sessions_done: number | null; sessions_done_source: string | null;
  remaining_sessions: number | null; alert: string; expected_end_date: string | null; expected_end_source: string | null;
  can_edit: boolean; guardian_phone?: string | null };

const board = (u: string, cls: string | null = ID.class.QN_K4_U10) =>
  asUser(sql, u, async (tx) => (await tx`select p from public.renewal_board(null, ${cls}::uuid) p`).map((r) => r.p as Row));
const row = async (enr: string, u = M) => (await board(u)).find((r) => r.enrollment_id === enr)!;

beforeAll(async () => {
  ({ sql, drop } = await createTestDb());
  await setClock(sql, "2026-12-16T05:00:00Z"); // thứ 4, 16/12/2026 giờ VN
  await seedBase(sql);
});
afterAll(async () => { await drop?.(); });

describe("báo đỏ khi còn <= 2 buổi", () => {
  it("chưa nhập số buổi -> Chưa đủ dữ liệu; nhập tay -> tính còn lại, đỏ khi còn <= 2", async () => {
    const sid = await addStudent(sql, ID.branch.QN);
    const enr = await enroll(sql, { managerId: M, studentId: sid, classId: ID.class.QN_K4_U10, planId: ID.plan.std1m, startDate: "2026-12-14" });
    let r = await row(enr);
    expect(r).toMatchObject({ registered_sessions: 12, sessions_done: null, alert: "NO_DATA", can_edit: true });

    await rpc(sql, M, "set_enrollment_renewal", [enr, 9, null]);
    r = await row(enr);
    expect(r).toMatchObject({ sessions_done: 9, sessions_done_source: "MANUAL", remaining_sessions: 3, alert: "OK" });

    await rpc(sql, M, "set_enrollment_renewal", [enr, 10, "2027-01-08"]);
    r = await row(enr);
    expect(r).toMatchObject({ remaining_sessions: 2, alert: "RED", expected_end_date: "2027-01-08", expected_end_source: "MANUAL" });
    await rpc(sql, M, "set_enrollment_renewal", [enr, 13, null]);
    expect((await row(enr)).alert).toBe("RED");
  });

  it("buổi bảo lưu khóa trước cộng vào số buổi đăng ký", async () => {
    const sid = await addStudent(sql, ID.branch.QN);
    const enr = await enroll(sql, { managerId: M, studentId: sid, classId: ID.class.QN_K4_U10, planId: ID.plan.std1m, startDate: "2026-12-14" });
    await rpc(sql, M, "add_opening_carryover", [enr, 3, null]);
    await rpc(sql, M, "set_enrollment_renewal", [enr, 10, null]);
    expect(await row(enr)).toMatchObject({ registered_sessions: 15, remaining_sessions: 5, alert: "OK" });
  });

  it("ngày dự kiến tự tính theo lịch buổi đã tạo; thiếu lịch thì không bịa ngày", async () => {
    const sid = await addStudent(sql, ID.branch.QN);
    const enr = await enroll(sql, { managerId: M, studentId: sid, classId: ID.class.QN_K4_U10, planId: ID.plan.std1m, startDate: "2026-12-14" });
    await rpc(sql, M, "set_enrollment_renewal", [enr, 10, null]);
    expect(await row(enr)).toMatchObject({ expected_end_date: null, expected_end_source: "INSUFFICIENT_SCHEDULE" });
    await addSessions(sql, ID.class.QN_K4_U10, ID.course.QN_K4, ["2026-12-18", "2026-12-21", "2026-12-23"]);
    expect(await row(enr)).toMatchObject({ expected_end_date: "2026-12-21", expected_end_source: "SCHEDULE" });
  });

  it("ngày dự kiến không được trước ngày bắt đầu; chỉ quản lý chi nhánh được sửa", async () => {
    const sid = await addStudent(sql, ID.branch.QN);
    const enr = await enroll(sql, { managerId: M, studentId: sid, classId: ID.class.QN_K4_U10, planId: ID.plan.std1m, startDate: "2026-12-14" });
    await expect(rpc(sql, M, "set_enrollment_renewal", [enr, 1, "2026-12-01"])).rejects.toThrow(/sau ngày bắt đầu/);
    for (const u of [ID.user.coachQN, ID.user.careQN, ID.user.managerPM, ID.user.parentA]) {
      await expect(rpc(sql, u, "set_enrollment_renewal", [enr, 1, null])).rejects.toThrow(/quyền/);
    }
  });

  it("HLV xem được nhưng không thấy SĐT phụ huynh; phụ huynh và chi nhánh khác không thấy gì", async () => {
    const coach = await board(ID.user.coachQN);
    expect(coach.length).toBeGreaterThan(0);
    expect(coach.every((r) => !r.can_edit && r.guardian_phone == null)).toBe(true);
    expect(await board(ID.user.parentA)).toHaveLength(0);
    expect(await board(ID.user.managerPM)).toHaveLength(0);
  });
});

describe("+1 buổi cho cả lớp", () => {
  it("cộng cho học viên đang học hôm nay, bỏ qua người chưa bắt đầu, không học thứ này, nghỉ không trừ buổi; -1 để hoàn tác", async () => {
    const cls = ID.class.QN_U10;
    const ids = await Promise.all([1, 2, 3, 4].map(() => addStudent(sql, ID.branch.QN)));
    const a = await enroll(sql, { managerId: M, studentId: ids[0], classId: cls, planId: ID.plan.std1m, startDate: "2026-12-01" });
    const b = await enroll(sql, { managerId: M, studentId: ids[1], classId: cls, planId: ID.plan.std1m, startDate: "2026-12-20" });
    const c = await enroll(sql, { managerId: M, studentId: ids[2], classId: cls, planId: ID.plan.twice2m, startDate: "2026-12-01", weekdays: [1, 5] });
    const d = await enroll(sql, { managerId: M, studentId: ids[3], classId: cls, planId: ID.plan.std1m, startDate: "2026-12-01" });
    await sql`insert into student_leaves (student_id, from_date, to_date, reason, status, charge)
      values (${ids[3]}, '2026-12-16', '2026-12-16', 'Ốm', 'APPROVED', false)`;
    await rpc(sql, M, "set_enrollment_renewal", [a, 5, null]);

    expect(await rpc<number>(sql, M, "bump_class_sessions", [cls, 1])).toBe(1);
    const done = async (e: string) => (await sql`select sessions_done_manual n from enrollments where id = ${e}`)[0].n;
    expect([await done(a), await done(b), await done(c), await done(d)]).toEqual([6, null, null, null]);
    await rpc(sql, M, "bump_class_sessions", [cls, -1]);
    expect(await done(a)).toBe(5);
    await expect(rpc(sql, M, "bump_class_sessions", [cls, 3])).rejects.toThrow(/1 buổi/);
    await expect(rpc(sql, ID.user.coachQN, "bump_class_sessions", [cls, 1])).rejects.toThrow(/quyền/);
  });
});
