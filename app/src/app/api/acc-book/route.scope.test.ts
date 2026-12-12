import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/acc-book 기관 범위 검사 — 수정(update)은 기존 행의 org 로 판정하고, 장부에 연결하는
 * 거래처는 그 기관 범위여야 한다. 인메모리 DB 대역으로 "행이 실제로 바뀌었는가"를 확인한다.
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

import { POST } from "./route";

function post(body: Record<string, unknown>) {
  return POST(new NextRequest("http://t/api/acc-book", { method: "POST", body: JSON.stringify(body) }));
}
const book = (id: number) => h.fake.tables.acc_book.find((r) => r.acc_book_id === id)!;
const newRow = (over: Record<string, unknown> = {}) => ({
  org_id: 10,
  incm_sec_cd: 2,
  acc_sec_cd: 82,
  item_sec_cd: 86,
  acc_date: "20260601",
  content: "새 거래",
  acc_amt: 1000,
  ...over,
});

beforeEach(() => {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    // u1 은 기관 10 에만 소속
    user_organ: [{ user_id: "u1", org_id: 10 }],
    organ: [
      { org_id: 10, acc_from: "20260101", acc_to: "20261231", pre_acc_from: null },
      { org_id: 11, acc_from: "20260101", acc_to: "20261231", pre_acc_from: null },
    ],
    customer: [
      { cust_id: 1, org_id: null, name: "익명" },
      { cust_id: 100, org_id: 10, name: "우리거래처" },
      { cust_id: 200, org_id: 11, name: "남의거래처" },
      { cust_id: 300, org_id: null, name: "기관미지정-이미연결" },
      { cust_id: 301, org_id: null, name: "기관미지정-미연결" },
    ],
    acc_book: [
      { acc_book_id: 1, org_id: 10, cust_id: 100, content: "우리 행", acc_date: "20260601", acc_amt: 1000 },
      { acc_book_id: 2, org_id: 11, cust_id: 200, content: "남의 행", acc_date: "20260601", acc_amt: 5000 },
      { acc_book_id: 3, org_id: 10, cust_id: 300, content: "옛 연결", acc_date: "20260601", acc_amt: 700 },
    ],
  });
});

describe("POST /api/acc-book update — 기존 행의 기관으로 판정", () => {
  it("본문에 내 기관 org_id 를 적어도 다른 기관 행은 403 이고 행은 그대로다", async () => {
    const res = await post({
      action: "update",
      acc_book_id: 2,
      data: { org_id: 10, content: "바뀜", acc_amt: 1 },
    });
    expect(res.status).toBe(403);
    expect(book(2)).toMatchObject({ org_id: 11, content: "남의 행", acc_amt: 5000 });
    expect(h.fake.writesTo("acc_book")).toHaveLength(0);
  });

  it("내 기관 행은 수정되고, 본문의 org_id·acc_book_id 는 버려진다", async () => {
    const res = await post({
      action: "update",
      acc_book_id: 1,
      data: { org_id: 11, acc_book_id: 999, content: "수정됨" },
    });
    expect(res.status).toBe(200);
    expect(book(1)).toMatchObject({ acc_book_id: 1, org_id: 10, content: "수정됨" });

    const [write] = h.fake.writesTo("acc_book");
    expect(write.payload).toEqual({ content: "수정됨" });
    // 수정 쿼리에 검증된 org 조건이 걸린다
    expect(write.filters).toContainEqual({ kind: "eq", col: "org_id", val: 10 });
    expect(write.filters).toContainEqual({ kind: "eq", col: "acc_book_id", val: 1 });
  });

  it("없는 행은 404, acc_book_id·data 가 없으면 400", async () => {
    expect((await post({ action: "update", acc_book_id: 777, data: { content: "x" } })).status).toBe(404);
    expect((await post({ action: "update", data: { org_id: 10, content: "x" } })).status).toBe(400);
    expect((await post({ action: "update", acc_book_id: 1 })).status).toBe(400);
  });

  it("비로그인은 401", async () => {
    h.user = null;
    const res = await post({ action: "update", acc_book_id: 1, data: { content: "x" } });
    expect(res.status).toBe(401);
    expect(book(1).content).toBe("우리 행");
  });
});

describe("POST /api/acc-book — 장부에 연결하는 거래처의 기관 범위", () => {
  it("insert: 그 기관 거래처는 연결된다", async () => {
    const res = await post({ action: "insert", data: newRow({ cust_id: 100 }) });
    expect(res.status).toBe(200);
    expect(h.fake.tables.acc_book).toHaveLength(4);
  });

  it("insert: 거래처 미선택(-999)은 공용 익명으로 연결된다", async () => {
    const res = await post({ action: "insert", data: newRow({ cust_id: -999 }) });
    expect(res.status).toBe(200);
    expect((await res.json()).cust_id).toBe(1);
  });

  it("insert: 다른 기관 거래처는 403 이고 행이 생기지 않는다", async () => {
    const res = await post({ action: "insert", data: newRow({ cust_id: 200 }) });
    expect(res.status).toBe(403);
    expect(h.fake.tables.acc_book).toHaveLength(3);
  });

  it("insert: 기관 미지정 거래처는 그 기관 장부가 이미 참조할 때만 연결된다", async () => {
    expect((await post({ action: "insert", data: newRow({ cust_id: 300 }) })).status).toBe(200);
    expect((await post({ action: "insert", data: newRow({ cust_id: 301 }) })).status).toBe(403);
  });

  it("insert: 없는 거래처는 400", async () => {
    expect((await post({ action: "insert", data: newRow({ cust_id: 98765 }) })).status).toBe(400);
  });

  it("update: 다른 기관 거래처로 바꿀 수 없다", async () => {
    const res = await post({ action: "update", acc_book_id: 1, data: { cust_id: 200 } });
    expect(res.status).toBe(403);
    expect(book(1).cust_id).toBe(100);
  });

  it("update: 이미 연결된 거래처를 그대로 실어 보내는 수정은 통과한다", async () => {
    const res = await post({ action: "update", acc_book_id: 3, data: { cust_id: 300, content: "내용만" } });
    expect(res.status).toBe(200);
    expect(book(3)).toMatchObject({ cust_id: 300, content: "내용만" });
  });
});
