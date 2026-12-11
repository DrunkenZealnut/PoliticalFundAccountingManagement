import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  requireOrgMembership,
  requireUser,
  type MembershipQueryClient,
} from "./require-org-membership";

// 가드는 service_role 키가 없으면 500 으로 멈춘다 — 기본 케이스는 키가 있는 상태로 돈다.
vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
});

/**
 * requireOrgMembership 공통 가드 유닛 테스트.
 * createSupabaseServer(SSR 인증)를 모킹하고, service_role 클라이언트는
 * user_organ 조회 체인만 갖는 fake로 주입한다.
 */
const state: {
  user: { id: string } | null;
  membership: Record<string, unknown> | null;
  membershipError: unknown;
} = {
  user: { id: "u1" },
  membership: { org_id: 10 },
  membershipError: null,
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServer: vi.fn(() =>
    Promise.resolve({
      auth: {
        getUser: vi.fn(() => Promise.resolve({ data: { user: state.user }, error: null })),
      },
    })
  ),
}));

function fakeClient(): MembershipQueryClient {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: state.membership, error: state.membershipError }),
          }),
        }),
      }),
    }),
  };
}

function reset() {
  state.user = { id: "u1" };
  state.membership = { org_id: 10 };
  state.membershipError = null;
}
beforeEach(reset);

describe("requireOrgMembership", () => {
  it("정상 소속이면 ok=true + userId/orgId 반환", async () => {
    const r = await requireOrgMembership(10, fakeClient());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.userId).toBe("u1");
      expect(r.orgId).toBe(10);
    }
  });

  it("orgId가 문자열이어도 정수로 정규화한다", async () => {
    const r = await requireOrgMembership("10", fakeClient());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.orgId).toBe(10);
  });

  it.each([[undefined], [null], ["abc"], [0], [-5], [1.5]])(
    "유효하지 않은 orgId(%s)는 400",
    async (bad) => {
      const r = await requireOrgMembership(bad, fakeClient());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.response.status).toBe(400);
    }
  );

  it("비로그인 시 401", async () => {
    state.user = null;
    const r = await requireOrgMembership(10, fakeClient());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(401);
  });

  it("해당 org 비소속이면 403", async () => {
    state.membership = null;
    const r = await requireOrgMembership(10, fakeClient());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(403);
  });

  it("멤버십 조회 오류는 403이 아니라 500", async () => {
    state.membershipError = { message: "db down" };
    const r = await requireOrgMembership(10, fakeClient());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(500);
  });

  it("orgId 검증이 인증보다 먼저 — 비로그인이어도 잘못된 orgId면 400", async () => {
    state.user = null;
    const r = await requireOrgMembership(0, fakeClient());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(400);
  });
});

describe("requireOrgMembership — service_role 키 미설정", () => {
  it("키가 없으면 소속 여부와 무관하게 500 (anon 대체 없이 멈춘다)", async () => {
    const saved = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = await requireOrgMembership(10, fakeClient());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.response.status).toBe(500);
    } finally {
      process.env.SUPABASE_SERVICE_ROLE_KEY = saved;
      errSpy.mockRestore();
    }
  });
});

describe("requireUser", () => {
  it("로그인 사용자면 ok + userId", async () => {
    state.user = { id: "u1" };
    const r = await requireUser();
    expect(r).toEqual({ ok: true, userId: "u1" });
  });
  it("비로그인은 401", async () => {
    state.user = null;
    const r = await requireUser();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(401);
    state.user = { id: "u1" };
  });
});
