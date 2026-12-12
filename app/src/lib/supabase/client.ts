import { createClient } from "@supabase/supabase-js";

/**
 * 브라우저용 Supabase 클라이언트 (pfam 스키마).
 *
 * Supabase Auth 를 쓰지 않는다(앱 비밀번호 잠금). 모든 쿼리는 같은 출처의
 * `/api/db/rest/v1/...` 프록시로 가고, 서버가 앱 세션을 확인한 뒤 service_role 키로
 * Supabase 에 전달한다. 그래서 브라우저에는 실제 키가 없다(apikey 는 자리표시자).
 */
let browserClient: ReturnType<typeof build> | null = null;

function build() {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost";
  return createClient(`${origin}/api/db`, "app-session-proxy", {
    db: { schema: "pfam" },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** 브라우저에서는 한 인스턴스를 재사용한다(SSR 렌더 중에는 매번 새로 만든다). */
export function createSupabaseBrowser() {
  if (typeof window === "undefined") return build();
  browserClient ??= build();
  return browserClient;
}
