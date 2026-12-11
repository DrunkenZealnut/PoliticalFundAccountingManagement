import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

/**
 * service_role 전용 supabase 클라이언트 (pfam 스키마) — API 라우트 공용.
 *
 * 과거 라우트들은 `SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY` 로 키를
 * 골랐다. 서비스 키가 빠진 배포에서는 조용히 anon 키로 동작해 권한 경로가 어긋난다.
 * 여기서는 대체 키를 두지 않는다 — 키가 없으면 요청 시점에 실패(500)한다.
 *
 * 클라이언트는 첫 사용 때 만든다(지연 생성). 모듈 최상위에서 바로 만들면 환경변수가
 * 없는 빌드·임포트 단계에서 `supabaseKey is required` 로 죽기 때문이다.
 */

export class ServiceRoleKeyMissingError extends Error {
  constructor() {
    super("SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다");
    this.name = "ServiceRoleKeyMissingError";
  }
}

/** 서비스 키가 설정돼 있는지(공백만 있는 값은 없는 것으로 본다). */
export function hasServiceRoleKey(): boolean {
  return (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim() !== "";
}

/**
 * 서비스 키가 없으면 500 응답을, 있으면 null 을 돌려준다.
 * 핸들러 첫머리에서 `const r = serviceKeyMissingResponse(); if (r) return r;` 로 쓴다.
 */
export function serviceKeyMissingResponse(): NextResponse | null {
  if (hasServiceRoleKey()) return null;
  console.error("[api] SUPABASE_SERVICE_ROLE_KEY 미설정 — 요청을 처리하지 않습니다");
  return NextResponse.json({ error: "서버 설정 오류입니다" }, { status: 500 });
}

function buildClient() {
  if (!hasServiceRoleKey()) throw new ServiceRoleKeyMissingError();
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { db: { schema: "pfam" } },
  );
}

export type ServiceClient = ReturnType<typeof buildClient>;

/**
 * 지연 생성되는 service_role 클라이언트. 모듈 최상위에서 불러도 안전하다.
 * 서비스 키가 없으면 첫 사용 시 `ServiceRoleKeyMissingError` 를 던진다(anon 대체 없음).
 */
export function createServiceClient(): ServiceClient {
  let real: ServiceClient | null = null;
  return new Proxy({} as ServiceClient, {
    get(_target, prop) {
      real ??= buildClient();
      const value = Reflect.get(real as object, prop, real);
      return typeof value === "function" ? value.bind(real) : value;
    },
  });
}
