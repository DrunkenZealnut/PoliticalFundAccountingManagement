import { NextResponse } from "next/server";
import { APP_SESSION_COOKIE } from "@/lib/app-auth/token";

/** POST /api/app-auth/logout — 세션 쿠키를 지운다. */
export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(APP_SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
