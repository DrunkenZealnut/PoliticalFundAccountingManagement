// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/system/export-sqlite (자료백업) — 거래처·주소의 기관 범위.
 *  - 파일에 실리는 거래처는 "그 기관 소유 · 익명 · 그 기관 실장부(ACC_BOOK)가 참조"뿐이다.
 *    그 밖의 거래처와 주소는 실리지 않는다.
 *  - 내보낸 장부에 거래처 없는 행(FK 고아)이 없다.
 *  - 변경이력(ACC_BOOK_BAK)의 참조는 거래처를 끌어오지 못한다 — 범위 밖을 가리키는 이력 행은
 *    표준 익명(-999)으로 나간다.
 * 라우트가 만든 .db 를 실제로 열어 확인한다.
 *
 * 시드에는 다른 기관 거래처(201)를 직접 참조하는 장부 행도 있다. 그런 연결을 막는 일은 DB 쪽에서
 * 따로 다루므로, 이 테스트는 그 거래처·주소가 실리는지 여부를 정답으로 정하지 않는다
 * (정의를 벗어난 것이 없는지와 FK 고아가 없는지만 본다).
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

import { GET } from "./route";

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await initSqlJs({
    wasmBinary: readFileSync(path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm")),
  });
});

const organ = (orgId: number, name: string) => ({
  org_id: orgId,
  org_sec_cd: 50, // 후보자·후원회가 아닌 단일 기관(페어 없음)
  org_name: name,
  reg_num: "1234567890",
  userid: "user",
  passwd: "pass",
  acc_from: "20260101",
  acc_to: "20261231",
});
const cust = (custId: number, orgId: number | null, name: string) => ({
  cust_id: custId,
  cust_sec_cd: 63,
  reg_num: "900101",
  name,
  org_id: orgId,
});
const book = (id: number, orgId: number, custId: number, incm = 2) => ({
  acc_book_id: id,
  org_id: orgId,
  incm_sec_cd: incm,
  acc_sec_cd: incm,
  item_sec_cd: incm === 1 ? 94 : 97,
  exp_sec_cd: 0,
  cust_id: custId,
  acc_date: "20260601",
  content: `거래 ${id}`,
  acc_amt: 1000,
  rcp_yn: "N",
});
const addr = (custId: number, text: string) => ({ cust_id: custId, cust_seq: 1, addr: text });

beforeEach(() => {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    user_organ: [{ user_id: "u1", org_id: 10 }],
    organ: [organ(10, "우리기관"), organ(11, "남의기관")],
    customer: [
      cust(1, null, "익명"),
      cust(100, 10, "우리-사용"),
      cust(101, 10, "우리-미사용"),
      cust(200, 11, "남의-미참조"),
      cust(201, 11, "남의-우리장부가참조"),
      cust(300, null, "미지정-우리장부가참조"),
      cust(301, null, "미지정-미참조"),
      cust(302, null, "미지정-우리이력만참조"),
      cust(202, 11, "남의-우리이력만참조"),
    ],
    customer_addr: [
      addr(100, "우리 주소"),
      addr(200, "남의 주소"),
      addr(201, "참조 주소"),
      addr(301, "미참조 주소"),
      addr(202, "이력만 참조하는 남의 주소"),
      addr(302, "이력만 참조하는 미지정 주소"),
    ],
    acc_book: [
      book(1, 10, 100, 1),
      book(2, 10, 201), // 다른 기관 거래처를 직접 참조 — 실리는지 여부는 단언하지 않는다(위 주석)
      book(3, 10, 300),
      book(4, 10, 1),
      book(5, 11, 200), // 다른 기관의 거래
    ],
    acc_book_bak: [
      // 변경이력은 거래처에 FK 가 없다 — 어떤 번호든 들어 있을 수 있다.
      { ...book(1, 10, 302), bak_id: 1, work_kind: 1 },
      { ...book(2, 10, 202), bak_id: 2, work_kind: 1 },
      { ...book(3, 10, 101), bak_id: 3, work_kind: 2 }, // 우리 거래처를 가리키는 이력
    ],
  });
});

async function exportDb(qs: string) {
  const res = await GET(new NextRequest(`http://t/api/system/export-sqlite?${qs}`));
  expect(res.status).toBe(200);
  const db = new SQL.Database(new Uint8Array(await res.arrayBuffer()));
  const column = (sql: string) => (db.exec(sql)[0]?.values ?? []).map((v) => v[0]);
  return { column };
}

const ORPHANS = `SELECT COUNT(*) FROM ACC_BOOK b LEFT JOIN CUSTOMER c ON c.CUST_ID = b.CUST_ID WHERE c.CUST_ID IS NULL`;
const BAK_ORPHANS = `SELECT COUNT(*) FROM ACC_BOOK_BAK b LEFT JOIN CUSTOMER c ON c.CUST_ID = b.CUST_ID WHERE c.CUST_ID IS NULL`;

/**
 * 파일에 실릴 수 있는 거래처(시드 기준): 그 기관 소유 · 익명(공용 익명, PFund2 표준 -999) ·
 * 그 기관 실장부가 참조하는 거래처.
 */
function allowedCustIds(orgId: number): Set<number> {
  const customers = h.fake.tables.customer;
  const own = customers.filter((c) => c.org_id === orgId);
  const anonymous = customers.filter((c) => c.org_id === null && c.name === "익명");
  const referenced = h.fake.tables.acc_book.filter((b) => b.org_id === orgId).map((b) => b.cust_id);
  return new Set<number>([
    -999,
    ...[...own, ...anonymous].map((c) => Number(c.cust_id)),
    ...referenced.map(Number),
  ]);
}

describe("자료백업 — 거래처·주소 범위", () => {
  it.each(["", "&mode=master", "&mode=data1"])(
    "그 기관 소유·익명·실장부 참조 거래처만 싣는다 — 그 밖의 거래처·주소는 없다 (orgId=10%s)",
    async (mode) => {
      const { column } = await exportDb(`orgId=10${mode}`);
      const allowed = allowedCustIds(10);

      const custIds = column("SELECT CUST_ID FROM CUSTOMER") as number[];
      expect(custIds.filter((id) => !allowed.has(id))).toEqual([]);
      // 주소는 실린 거래처의 것만 — 거래처 없이 주소만 실리지 않는다.
      const addrCustIds = column("SELECT CUST_ID FROM CUSTOMER_ADDR") as number[];
      expect(addrCustIds.filter((id) => !custIds.includes(id))).toEqual([]);

      // 정의 밖: 다른 기관 거래처(200·202), 기관 미지정이면서 장부가 참조하지 않는 거래처(301·302).
      for (const id of [200, 202, 301, 302]) expect(custIds).not.toContain(id);
      const addrs = column("SELECT ADDR FROM CUSTOMER_ADDR");
      for (const text of [
        "남의 주소",
        "미참조 주소",
        "이력만 참조하는 남의 주소",
        "이력만 참조하는 미지정 주소",
      ]) {
        expect(addrs).not.toContain(text);
      }
    },
  );

  it.each(["", "&mode=master"])(
    "그 기관 소유 거래처·주소와 익명은 빠지지 않는다 (orgId=10%s)",
    async (mode) => {
      const { column } = await exportDb(`orgId=10${mode}`);

      const custIds = column("SELECT CUST_ID FROM CUSTOMER");
      // -999 는 PFund2 표준 익명(항상 보장), 1 은 공용 익명, 100·101 은 우리 거래처(미사용 포함).
      for (const id of [-999, 1, 100, 101]) expect(custIds).toContain(id);
      expect(column("SELECT ADDR FROM CUSTOMER_ADDR")).toContain("우리 주소");
    },
  );

  it.each(["", "&mode=data1", "&mode=master"])(
    "변경이력만 참조하는 거래처·주소는 들어가지 않는다 (orgId=10%s)",
    async (mode) => {
      const { column } = await exportDb(`orgId=10${mode}`);

      const custIds = column("SELECT CUST_ID FROM CUSTOMER");
      expect(custIds).not.toContain(202); // 다른 기관 거래처
      expect(custIds).not.toContain(302); // 기관 미지정 거래처
      const names = column("SELECT NAME FROM CUSTOMER");
      expect(names).not.toContain("남의-우리이력만참조");
      expect(names).not.toContain("미지정-우리이력만참조");
      const addrs = column("SELECT ADDR FROM CUSTOMER_ADDR");
      expect(addrs).not.toContain("이력만 참조하는 남의 주소");
      expect(addrs).not.toContain("이력만 참조하는 미지정 주소");
    },
  );

  it("범위 밖 거래처를 가리키는 변경이력 행은 표준 익명으로 나가고, 우리 거래처를 가리키는 행은 그대로다", async () => {
    const { column } = await exportDb("orgId=10");

    expect(column("SELECT CUST_ID FROM ACC_BOOK_BAK ORDER BY BAK_ID")).toEqual([-999, -999, 101]);
    expect(column(BAK_ORPHANS)).toEqual([0]);
  });

  it("full: 내보낸 장부에 거래처 없는 행이 없다(FK 고아 0)", async () => {
    const { column } = await exportDb("orgId=10");
    expect(column("SELECT COUNT(*) FROM ACC_BOOK")).toEqual([4]);
    expect(column(ORPHANS)).toEqual([0]);
    // 기관 미지정 거래처라도 우리 장부가 참조하면 실린다(윈도우 프로그램이 고아 행을 버린다).
    expect(column("SELECT CUST_ID FROM CUSTOMER")).toContain(300);
  });

  it("master: 거래는 싣지 않는다", async () => {
    const { column } = await exportDb("orgId=10&mode=master");
    expect(column("SELECT COUNT(*) FROM ACC_BOOK")).toEqual([0]);
  });

  it("data1: 내보내는 거래·이력에 거래처 없는 행이 없다", async () => {
    const { column } = await exportDb("orgId=10&mode=data1");
    // 101 은 우리 거래처이고 변경이력이 참조한다 — 범위 안이므로 이력의 참조로도 들어간다.
    expect(column("SELECT CUST_ID FROM CUSTOMER")).toContain(101);
    expect(column(ORPHANS)).toEqual([0]);
    expect(column(BAK_ORPHANS)).toEqual([0]);
  });

  it("거래처·주소를 기관 조건 없이 통째로 읽지 않는다", async () => {
    await exportDb("orgId=10");
    const reads = h.fake.ops.filter(
      (o) => o.op === "select" && (o.table === "customer" || o.table === "customer_addr"),
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) {
      const scoped = r.filters.some(
        (f) => (f.kind === "eq" && f.col === "org_id") || (f.kind === "in" && f.col === "cust_id"),
      );
      expect(scoped, `${r.table} 조회에 범위 조건이 없다`).toBe(true);
    }
  });

  it("소속되지 않은 기관은 403", async () => {
    const res = await GET(new NextRequest("http://t/api/system/export-sqlite?orgId=11"));
    expect(res.status).toBe(403);
  });
});
