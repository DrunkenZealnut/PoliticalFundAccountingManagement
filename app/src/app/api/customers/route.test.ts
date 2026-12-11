import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/customers 기관 범위 검사 — 수정으로 거래처의 소속 기관을 바꿀 수 없다.
 */
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  return { user: { id: "u1" } as { id: string } | null, fake: null as unknown as FakeSupabase };
});

vi.mock("@supabase/supabase-js", async () => {
  const { createFakeSupabase } = await import("@/__tests__/fake-supabase");
  h.fake = createFakeSupabase();
  return { createClient: vi.fn(() => h.fake.client) };
});
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServer: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
  })),
}));

import { GET, POST } from "./route";

function post(body: Record<string, unknown>) {
  return POST(new NextRequest("http://t/api/customers", { method: "POST", body: JSON.stringify(body) }));
}
const cust = (id: number) => h.fake.tables.customer.find((r) => r.cust_id === id)!;

beforeEach(() => {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    user_organ: [{ user_id: "u1", org_id: 10 }],
    customer: [
      { cust_id: 1, org_id: null, name: "익명", tel: null },
      { cust_id: 100, org_id: 10, name: "우리거래처", tel: "02-000-0000" },
      { cust_id: 200, org_id: 11, name: "남의거래처", tel: "02-999-9999" },
    ],
  });
});

describe("POST /api/customers update", () => {
  it("본문에 다른 기관 org_id 를 실어도 거래처의 소속은 바뀌지 않는다", async () => {
    const res = await post({
      action: "update",
      cust_id: 100,
      data: { name: "이름변경", org_id: 11, cust_id: 555 },
    });
    expect(res.status).toBe(200);
    expect(cust(100)).toMatchObject({ cust_id: 100, org_id: 10, name: "이름변경" });

    const [write] = h.fake.writesTo("customer");
    expect(write.payload).toEqual({ name: "이름변경" });
    expect(write.filters).toContainEqual({ kind: "eq", col: "org_id", val: 10 });
  });

  it("다른 기관 거래처는 403 이고 그대로다", async () => {
    const res = await post({ action: "update", cust_id: 200, data: { name: "바뀜", org_id: 10 } });
    expect(res.status).toBe(403);
    expect(cust(200)).toMatchObject({ org_id: 11, name: "남의거래처" });
    expect(h.fake.writesTo("customer")).toHaveLength(0);
  });

  it("공용 익명은 수정할 수 없다", async () => {
    const res = await post({ action: "update", cust_id: 1, data: { name: "x" } });
    expect(res.status).toBe(403);
    expect(cust(1).name).toBe("익명");
  });

  it("data 가 없으면 400", async () => {
    expect((await post({ action: "update", cust_id: 100 })).status).toBe(400);
  });
});

describe("GET /api/customers", () => {
  it("그 기관 거래처만 돌려준다", async () => {
    const res = await GET(new NextRequest("http://t/api/customers?orgId=10"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Array<{ cust_id: number }>).map((c) => c.cust_id)).toEqual([100]);
  });
  it("소속되지 않은 기관은 403", async () => {
    expect((await GET(new NextRequest("http://t/api/customers?orgId=11"))).status).toBe(403);
  });
});
