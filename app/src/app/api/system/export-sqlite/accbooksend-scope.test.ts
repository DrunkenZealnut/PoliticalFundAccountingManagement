// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/system/export-sqlite (자료백업) — 전송 이력(ACCBOOKSEND)의 기관 범위.
 *
 * 내보내는 ACC_BOOK 에는 자금원 재배분으로 분할된 행이 있고, 그 번호는 파일 안에서만 쓰는
 * 임시 번호(기존 최대 +1)다. 이 임시 번호가 다른 기관의 실제 거래 번호와 같을 때 그 기관의
 * 전송 이력이 섞여 들어가면 안 된다. 분할이 실제로 일어나는 픽스처로 확인한다.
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

import { GET, selectOrgAccBookSend } from "./route";

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await initSqlJs({
    wasmBinary: readFileSync(path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm")),
  });
});

const organ = (orgId: number, name: string) => ({
  org_id: orgId,
  org_sec_cd: 50,
  org_name: name,
  reg_num: "1234567890",
  userid: "user",
  passwd: "pass",
  acc_from: "20260101",
  acc_to: "20261231",
});
const book = (p: Record<string, unknown>) => ({
  org_id: 10,
  incm_sec_cd: 1,
  acc_sec_cd: 84,
  item_sec_cd: 86,
  exp_sec_cd: 0,
  cust_id: 1,
  acc_date: "20260101",
  content: "거래",
  acc_amt: 0,
  rcp_yn: "N",
  ...p,
});

beforeEach(() => {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    user_organ: [{ user_id: "u1", org_id: 10 }],
    organ: [organ(10, "우리기관"), organ(11, "남의기관")],
    customer: [{ cust_id: 1, cust_sec_cd: 63, name: "익명", org_id: null }],
    acc_book: [
      // 기관 10: 84 자금원 지출 150,000 이 84 수입 100,000 을 넘어 50,000 이 85 로 분할된다
      //   → 분할 행의 임시 번호 = 기존 최대(3) + 1 = 4.
      book({ acc_book_id: 1, acc_sec_cd: 84, incm_sec_cd: 1, acc_amt: 100000, acc_date: "20260101" }),
      book({ acc_book_id: 2, acc_sec_cd: 85, incm_sec_cd: 1, acc_amt: 100000, acc_date: "20260102" }),
      book({ acc_book_id: 3, acc_sec_cd: 84, incm_sec_cd: 2, acc_amt: 150000, acc_date: "20260103" }),
      // 기관 11: 실제 거래 번호가 4 — 위 임시 번호와 같다.
      book({ acc_book_id: 4, org_id: 11, acc_sec_cd: 1, item_sec_cd: 94, acc_amt: 7000 }),
    ],
    accbooksend: [
      { acc_book_id: 3, send_date: "20260110" }, // 기관 10 의 전송 이력
      { acc_book_id: 4, send_date: "20260222" }, // 기관 11 의 전송 이력
    ],
  });
});

async function exportDb(qs: string) {
  const res = await GET(new NextRequest(`http://t/api/system/export-sqlite?${qs}`));
  expect(res.status).toBe(200);
  const db = new SQL.Database(new Uint8Array(await res.arrayBuffer()));
  return (sql: string) => db.exec(sql)[0]?.values ?? [];
}

describe("자료백업 — 전송 이력 범위", () => {
  it("분할 행의 임시 번호가 다른 기관 거래 번호와 겹쳐도 그 기관의 전송 이력은 들어가지 않는다", async () => {
    const rows = await exportDb("orgId=10");

    // 전제: 분할이 실제로 일어나 임시 번호 4 가 파일에 있다.
    expect(rows("SELECT ACC_BOOK_ID FROM ACC_BOOK ORDER BY ACC_BOOK_ID")).toEqual([[1], [2], [3], [4]]);

    expect(rows("SELECT ACC_BOOK_ID, SEND_DATE FROM ACCBOOKSEND")).toEqual([[3, "20260110"]]);
  });

  it("전송 이력을 기관 조건 없이 통째로 읽지 않는다", async () => {
    await exportDb("orgId=10");

    const reads = h.fake.ops.filter((o) => o.op === "select" && o.table === "accbooksend");
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) {
      const byIds = r.filters.find((f) => f.kind === "in" && f.col === "acc_book_id");
      expect(byIds, "accbooksend 조회에 거래 번호 조건이 없다").toBeDefined();
      expect(byIds!.val).toEqual([1, 2, 3]); // 기관 10 의 실제 거래 번호만
    }
  });

  it("master 는 거래를 싣지 않으므로 전송 이력을 읽지 않는다", async () => {
    const rows = await exportDb("orgId=10&mode=master");
    expect(rows("SELECT COUNT(*) FROM ACCBOOKSEND")).toEqual([[0]]);
    expect(h.fake.ops.filter((o) => o.table === "accbooksend")).toEqual([]);
  });
});

describe("selectOrgAccBookSend", () => {
  const send = [
    { acc_book_id: 3, send_date: "a" },
    { acc_book_id: 4, send_date: "b" },
    { acc_book_id: 9, send_date: "c" },
  ];

  it("실제 거래 번호이면서 내보내는 거래인 것만 고른다", () => {
    const raw = [{ acc_book_id: 3 }, { acc_book_id: 9 }];
    const exported = [{ acc_book_id: 3 }, { acc_book_id: 4 }]; // 4 는 분할 임시 번호, 9 는 필터로 빠진 거래
    expect(selectOrgAccBookSend(send, raw, exported)).toEqual([{ acc_book_id: 3, send_date: "a" }]);
  });
});
