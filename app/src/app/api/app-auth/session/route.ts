import { NextResponse } from "next/server";
import { getAppSessionUser } from "@/lib/app-auth/server";

/** GET /api/app-auth/session — 로그인돼 있으면 오너 id 를 돌려준다(아니면 401). */
export async function GET() {
  const user = await getAppSessionUser();
  if (!user) return NextResponse.json({ user: null }, { status: 401 });
  return NextResponse.json({ user });
}
