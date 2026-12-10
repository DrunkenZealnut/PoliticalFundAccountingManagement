import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * /api/hwpx/generate 인가 가드 회귀 테스트.
 * 미들웨어가 /api 를 공개 경로로 두므로 라우트가 직접 로그인·소속 기관을 확인해야 한다.
 */
const state: {
  user: { id: string } | null;
  membership: Record<string, unknown> | null;
  membershipError: unknown;
} = { user: { id: "u1" }, membership: { org_id: 7 }, membershipError: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServer: vi.fn(() =>
    Promise.resolve({
      auth: {
        getUser: vi.fn(() => Promise.resolve({ data: { user: state.user }, error: null })),
      },
    })
  ),
}));

vi.mock("@supabase/supabase-js", () => {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn(() => chain);
  chain.eq = vi.fn(() => chain);
  chain.maybeSingle = vi.fn(() =>
    Promise.resolve({ data: state.membership, error: state.membershipError })
  );
  return { createClient: vi.fn(() => ({ from: vi.fn(() => chain) })) };
});

import { POST } from "./route";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/hwpx/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// 필드가 없는 일반(토큰 치환) 서식 — dataFill 아님
const VALID = { orgId: 7, formId: "20", values: {} };

describe("POST /api/hwpx/generate 인가", () => {
  beforeEach(() => {
    state.user = { id: "u1" };
    state.membership = { org_id: 7 };
    state.membershipError = null;
  });

  it("비로그인 → 401, 파일을 만들지 않는다", async () => {
    state.user = null;
    const res = await POST(req(VALID));
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error.code).toBe("UNAUTHORIZED");
    expect(res.headers.get("Content-Type")).not.toContain("hwp");
  });

  it("orgId 없음 → 400", async () => {
    const res = await POST(req({ formId: "20", values: {} }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_REQUEST");
  });

  it("소속되지 않은 기관 → 403", async () => {
    state.membership = null;
    const res = await POST(req(VALID));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("FORBIDDEN");
  });

  it("소속 조회 오류 → 500 (403으로 오인하지 않음)", async () => {
    state.membershipError = { message: "db down" };
    const res = await POST(req(VALID));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("AUTH_CHECK_FAILED");
  });

  it("로그인 + 소속 기관 → 200 HWPX", async () => {
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/hwp+zip");
  });
});
