import "server-only";
import type { Tx } from "./db";

/** Báo đỏ sắp hết buổi (RPC renewal_board / enrollment_renewal). */
export type RenewalInfo = {
  registered_sessions: number | null; package_sessions: number | null; carryover_sessions: number;
  sessions_done: number | null; sessions_done_source: "MANUAL" | "ATTENDANCE" | null;
  sessions_done_manual: number | null; sessions_done_updated_at: string | null;
  remaining_sessions: number | null; alert: "RED" | "OK" | "NO_DATA" | "NO_QUOTA";
  expected_end_date: string | null; expected_end_source: "MANUAL" | "SCHEDULE" | "INSUFFICIENT_SCHEDULE" | null;
  expected_end_manual: string | null;
};

export type RenewalRow = RenewalInfo & {
  enrollment_id: string; student_id: string; student_code: string; student_name: string; branch_id: string;
  class_id: string; class_name: string; course_name: string; plan_name: string | null; start_date: string;
  schedule_weekdays: number[] | null; can_edit: boolean;
  guardian_name: string | null; guardian_phone: string | null; guardian_zalo: boolean | null;
};

/** Ngưỡng báo đỏ: còn từ 2 buổi trở xuống (khớp SQL app.renewal_info). */
export const RED_THRESHOLD = 2;

export async function renewalBoard(tx: Tx, f: { branchId?: string | null; classId?: string | null } = {}): Promise<RenewalRow[]> {
  const rows = await tx`select p from public.renewal_board(${f.branchId ?? null}::uuid, ${f.classId ?? null}::uuid) p`;
  return rows.map((r) => r.p as RenewalRow);
}

export async function enrollmentRenewal(tx: Tx, enrollmentId: string): Promise<RenewalInfo> {
  const [r] = await tx`select public.enrollment_renewal(${enrollmentId}::uuid) as p`;
  return r.p as RenewalInfo;
}

/** Đỏ trước, sau đó còn ít buổi trước, chưa có dữ liệu cuối cùng. */
export function sortRenewal(rows: RenewalRow[]): RenewalRow[] {
  const rank = (r: RenewalRow) => (r.alert === "RED" ? 0 : r.alert === "OK" ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b)
    || (a.remaining_sessions ?? 9999) - (b.remaining_sessions ?? 9999)
    || a.student_name.localeCompare(b.student_name, "vi"));
}

export function remainingLabel(r: RenewalInfo): string {
  if (r.alert === "NO_QUOTA") return "Gói theo lượt";
  if (r.remaining_sessions == null) return "Chưa đủ dữ liệu";
  if (r.remaining_sessions < 0) return `Học vượt ${-r.remaining_sessions} buổi`;
  if (r.remaining_sessions === 0) return "Hết buổi";
  return `Còn ${r.remaining_sessions} buổi`;
}
