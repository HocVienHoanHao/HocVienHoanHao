import { NextResponse } from "next/server";
import { pingDatabase } from "@/lib/db";

/**
 * Giữ database Supabase gói Free không bị tự tạm dừng (Supabase dừng sau ~7 ngày không hoạt động).
 * Vercel Cron gọi mỗi ngày (vercel.json). Chỉ chạy `select 1` + kiểm tra Auth, không đọc dữ liệu nghiệp vụ.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const result: { db: boolean; auth: boolean } = { db: false, auth: false };
  try {
    result.db = await pingDatabase();
  } catch (e) {
    console.error("[keepalive] db", (e as Error).message);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (url && key) {
    try {
      const r = await fetch(`${url}/auth/v1/health`, { headers: { apikey: key }, cache: "no-store" });
      result.auth = r.ok;
    } catch (e) {
      console.error("[keepalive] auth", (e as Error).message);
    }
  }
  return NextResponse.json({ ok: result.db, ...result }, { status: result.db ? 200 : 503 });
}
