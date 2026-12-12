import { NextRequest, NextResponse } from "next/server";
import { getAppSessionUser } from "@/lib/app-auth/server";
import { serviceKeyMissingResponse } from "@/lib/api/service-client";

/**
 * 브라우저 → Supabase REST(PostgREST) 프록시 (앱 비밀번호 잠금 전환).
 *
 * 예전에는 브라우저가 anon 키 + 로그인 사용자 JWT 로 Supabase 를 직접 조회했고, RLS
 * (`auth.uid()` · user_organ)가 범위를 정했다. Supabase Auth 를 쓰지 않게 되면서
 * 브라우저 쿼리는 이 라우트를 거쳐 서버의 service_role 키로 나간다.
 *
 * 범위 제한:
 * - 앱 세션(서명 쿠키)이 유효해야 한다.
 * - `rest/v1/` 경로만 통과(auth·storage·admin 엔드포인트는 막는다). RPC 는 허용 목록만.
 * - 스키마는 `pfam` 만 — 공유 Supabase 의 다른 스키마에는 닿지 않게 프로필 헤더를 강제한다.
 */

const FORWARD_REQUEST_HEADERS = ["accept", "content-type", "prefer", "range", "range-unit", "x-client-info"];
const FORWARD_RESPONSE_HEADERS = ["content-type", "content-range", "preference-applied", "range-unit"];
const SCHEMA = "pfam";
/** 브라우저가 부르는 RPC 만 연다(delete_org_data 등 서버 전용 RPC 는 API 라우트로만). */
const ALLOWED_RPCS = new Set(["finalize_settlement"]);
const SEGMENT_RE = /^[A-Za-z0-9_]+$/;

type Ctx = { params: Promise<{ path?: string[] }> };

async function handle(request: NextRequest, ctx: Ctx): Promise<Response> {
  const keyMissing = serviceKeyMissingResponse();
  if (keyMissing) return keyMissing;
  if (!(await getAppSessionUser())) {
    return NextResponse.json({ message: "로그인이 필요합니다" }, { status: 401 });
  }

  const segments = (await ctx.params).path ?? [];
  if (segments[0] !== "rest" || segments[1] !== "v1" || !segments.every((s) => SEGMENT_RE.test(s))) {
    return NextResponse.json({ message: "허용되지 않는 경로입니다" }, { status: 404 });
  }
  if (segments[2] === "rpc" && !ALLOWED_RPCS.has(segments[3] ?? "")) {
    return NextResponse.json({ message: "허용되지 않는 함수입니다" }, { status: 403 });
  }

  const method = request.method.toUpperCase();
  const readOnly = method === "GET" || method === "HEAD";
  const profileHeader = readOnly ? "accept-profile" : "content-profile";
  const requested = request.headers.get(profileHeader);
  if (requested !== null && requested !== SCHEMA) {
    return NextResponse.json({ message: "허용되지 않는 스키마입니다" }, { status: 403 });
  }

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const v = request.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  headers.set(profileHeader, SCHEMA);
  headers.set("apikey", serviceKey);
  headers.set("authorization", `Bearer ${serviceKey}`);

  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const target = `${base}/${segments.map(encodeURIComponent).join("/")}${request.nextUrl.search}`;

  const upstream = await fetch(target, {
    method,
    headers,
    body: readOnly ? undefined : await request.arrayBuffer(),
    cache: "no-store",
  });

  const resHeaders = new Headers();
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const v = upstream.headers.get(name);
    if (v !== null) resHeaders.set(name, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers: resHeaders });
}

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
