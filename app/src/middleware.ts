import { NextResponse, type NextRequest } from "next/server";
import { APP_SESSION_COOKIE, sessionSigningKey, verifySessionToken } from "@/lib/app-auth/token";

/**
 * 앱 전체 잠금 — 서명 세션 쿠키가 없으면 페이지는 /login 으로, API 는 401.
 * 로그인 화면과 로그인 API 만 열어 둔다.
 */
const PUBLIC_PATHS = ["/login", "/api/app-auth/login"];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.includes(pathname);
  const authed = await verifySessionToken(
    request.cookies.get(APP_SESSION_COOKIE)?.value,
    sessionSigningKey({
      APP_SESSION_SECRET: process.env.APP_SESSION_SECRET,
      APP_PASSWORD: process.env.APP_PASSWORD,
    })
  );

  if (!authed && !isPublic) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "로그인이 필요합니다" }, { status: 401 });
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }

  if (authed && pathname === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
