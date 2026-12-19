"use server";
import { revalidatePath } from "next/cache";
import { asUser } from "@/lib/db";
import { requireViewer } from "@/lib/session";
import { DATE, InputError, UUID, runAction, str } from "./util";

/** Chỉ cho quay lại trang nội bộ của module học viên/báo đỏ. */
function safeBack(fd: FormData) {
  const back = str(fd, "back");
  return /^\/admin\/(renewals|students\/[0-9a-f-]{36})(\?[\w=&%.-]*)?$/i.test(back) ? back : "/admin/renewals";
}

/** Quản lý nhập số buổi học hiện tại và ngày dự kiến kết thúc khóa đăng ký (để trống = bỏ nhập tay). */
export async function saveRenewalAction(fd: FormData) {
  const v = await requireViewer();
  const enrollment = str(fd, "enrollment"), doneRaw = str(fd, "sessions_done"), end = str(fd, "expected_end");
  const back = safeBack(fd);
  await runAction(back, "Đã lưu số buổi và ngày dự kiến kết thúc", async () => {
    if (!UUID.test(enrollment)) throw new InputError("Đăng ký không hợp lệ");
    const done = doneRaw === "" ? null : Number(doneRaw);
    if (done !== null && (!Number.isInteger(done) || done < 0 || done > 1000)) throw new InputError("Số buổi học hiện tại không hợp lệ");
    if (end && !DATE.test(end)) throw new InputError("Ngày dự kiến kết thúc không hợp lệ");
    await asUser(v.id, (tx) => tx`select public.set_enrollment_renewal(${enrollment}::uuid, ${done}::int, ${end || null}::date)`);
    revalidatePath(back.split("?")[0]);
  });
}

/** Sau buổi tập: +1 buổi cho cả lớp (vắng vẫn trừ theo chính sách); -1 để hoàn tác nếu bấm nhầm. */
export async function bumpClassAction(fd: FormData) {
  const v = await requireViewer();
  const cls = str(fd, "class"), delta = str(fd, "delta") === "-1" ? -1 : 1, name = str(fd, "class_name").slice(0, 80);
  const back = safeBack(fd);
  let n = 0;
  await runAction(back, delta === 1 ? `Đã +1 buổi hôm nay cho lớp ${name}` : `Đã hoàn tác (-1 buổi) cho lớp ${name}`, async () => {
    if (!UUID.test(cls)) throw new InputError("Lớp không hợp lệ");
    const [r] = await asUser(v.id, (tx) => tx`select public.bump_class_sessions(${cls}::uuid, ${delta}::int) as n`);
    n = Number(r.n);
    if (n === 0) throw new InputError("Không có học viên nào học hôm nay trong lớp này (chưa bắt đầu, không học thứ này hoặc nghỉ không trừ buổi)");
    revalidatePath("/admin/renewals");
  });
}
