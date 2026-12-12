import { NextRequest, NextResponse } from "next/server";
import {
  APP_SESSION_COOKIE,
  APP_SESSION_MAX_AGE,
  MIN_APP_PASSWORD_LENGTH,
  sessionSigningKeyFromEnv,
  signSessionToken,
  timingSafeEqualString,
} from "@/lib/app-auth/token";

const FAILED_LOGIN_DELAY_MS = process.env.NODE_ENV === "test" ? 0 : 1000;

/**
 * POST /api/app-auth/login — 환경변수 비밀번호(APP_PASSWORD) 하나로 로그인한다.
 * 맞으면 서명 세션 쿠키(httpOnly)를 준다. 설정이 빠졌으면 로그인 자체를 막는다(500).
 */
export async function POST(request: NextRequest) {
  const appPassword = process.env.APP_PASSWORD ?? "";
  const signingKey = sessionSigningKeyFromEnv();
  if (!signingKey || !process.env.APP_OWNER_USER_ID) {
    console.error(
      `[app-auth] APP_PASSWORD(${MIN_APP_PASSWORD_LENGTH}자 이상) / APP_SESSION_SECRET(32자 이상) / APP_OWNER_USER_ID 설정을 확인하세요`
    );
    return NextResponse.json({ error: "서버 로그인 설정이 없습니다" }, { status: 500 });
  }

  let password = "";
  try {
    const body = (await request.json()) as { password?: unknown };
    password = typeof body.password === "string" ? body.password : "";
  } catch {
    // 빈 비밀번호로 처리
  }

  if (!password || !(await timingSafeEqualString(password, appPassword))) {
    // 대입 시도 늦추기(요청마다 고정 지연). IP 단위 제한은 Vercel WAF 로 거는 것을 권장.
    await new Promise((r) => setTimeout(r, FAILED_LOGIN_DELAY_MS));
    return NextResponse.json({ error: "비밀번호가 올바르지 않습니다" }, { status: 401 });
  }

  const res = NextResponse.json({ ok: true, userId: process.env.APP_OWNER_USER_ID });
  res.cookies.set(APP_SESSION_COOKIE, await signSessionToken(signingKey), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: APP_SESSION_MAX_AGE,
  });
  return res;
}
