// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import initSqlJs from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/system/import-sqlite (자료복구) 기관 범위 검사.
 *  - 전 기관 공용 코드표·계정관계(codeset/codevalue/acc_rel)는 어떤 정책에서도 바뀌지 않는다.
 *  - 파일의 ORG_ID·CUST_ID 를 믿지 않는다: 다른 기관의 행·거래처에 닿지 않는다.
 * 실제 sql.js 로 만든 .db 를 올리고, 인메모리 DB 대역의 상태로 검증한다.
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

let dbBytes: Uint8Array;

beforeAll(async () => {
  const wasmBinary = readFileSync(
    path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
  );
  const SQL = await initSqlJs({ wasmBinary });
  const db = new SQL.Database();
  // 올리는 파일: 코드표를 다르게 적고, 다른 기관 번호(11)·거래처 번호(200)를 가리킨다.
  db.run(`
    CREATE TABLE CODESET (CS_ID INTEGER, CS_NAME TEXT);
    INSERT INTO CODESET VALUES (1, '파일의 코드셋'), (77, '파일에만 있는 코드셋');
    CREATE TABLE CODEVALUE (CV_ID INTEGER, CS_ID INTEGER, CV_NAME TEXT);
    INSERT INTO CODEVALUE VALUES (82, 10, '파일의 계정명'), (999, 10, '파일에만 있는 코드');
    CREATE TABLE ACC_REL (ACC_REL_ID INTEGER, ORG_SEC_CD INTEGER, INCM_SEC_CD INTEGER,
      ACC_SEC_CD INTEGER, ITEM_SEC_CD INTEGER, EXP_SEC_CD INTEGER, INPUT_YN TEXT);
    INSERT INTO ACC_REL VALUES (1, 90, 1, 82, 86, 0, 'N');
    CREATE TABLE CUSTOMER (CUST_ID INTEGER, CUST_SEC_CD INTEGER, NAME TEXT, REG_NUM TEXT);
    INSERT INTO CUSTOMER VALUES (5, 63, '파일거래처', '900101');
    CREATE TABLE ACC_BOOK (ACC_BOOK_ID INTEGER, ORG_ID INTEGER, INCM_SEC_CD INTEGER,
      ACC_SEC_CD INTEGER, ITEM_SEC_CD INTEGER, EXP_SEC_CD INTEGER, CUST_ID INTEGER,
      ACC_DATE TEXT, CONTENT TEXT, ACC_AMT INTEGER, RCP_YN TEXT);
    INSERT INTO ACC_BOOK VALUES
      (1, 11, 1, 82, 86, 0, 5,    '20260601', '파일에 거래처 있음', 1000, 'N'),
      (2, 11, 2, 82, 86, 0, 200,  '20260602', '파일에 거래처 없음', 500,  'N'),
      (3, 11, 2, 82, 86, 0, -999, '20260603', '익명',               100,  'N');
    CREATE TABLE ALARM (YEAR TEXT, ORG_ID INTEGER, TYPE INTEGER, CHK_YN TEXT);
    INSERT INTO ALARM VALUES ('2026', 11, 1, 'Y');
    CREATE TABLE COL_ORGAN (ORG_ID INTEGER, ORG_SEC_CD INTEGER, ORG_NAME TEXT);
    INSERT INTO COL_ORGAN VALUES (11, 90, '파일의 취합기관');
    CREATE TABLE SUM_REPT (SUM_REPT_ID INTEGER, ORG_ID INTEGER, ORG_NAME TEXT);
    INSERT INTO SUM_REPT VALUES (7, 11, '파일의 총괄');
  `);
  dbBytes = db.export();
  db.close();
});

function upload(fields: Record<string, unknown>) {
  const file = {
    name: "backup.db",
    size: dbBytes.byteLength,
    arrayBuffer: async () =>
      dbBytes.buffer.slice(dbBytes.byteOffset, dbBytes.byteOffset + dbBytes.byteLength),
  };
  const all: Record<string, unknown> = { file, orgId: "10", ...fields };
  const request = { formData: async () => ({ get: (k: string) => all[k] ?? null }) };
  return POST(request as unknown as NextRequest);
}

const SHARED = {
  codeset: [
    { cs_id: 1, cs_name: "서버 코드셋" },
    { cs_id: 2, cs_name: "서버 코드셋2" },
  ],
  codevalue: [
    { cv_id: 82, cs_id: 10, cv_name: "보조금" },
    { cv_id: 86, cs_id: 11, cv_name: "선거비용" },
  ],
  acc_rel: [
    { acc_rel_id: 1, org_sec_cd: 90, incm_sec_cd: 1, acc_sec_cd: 82, item_sec_cd: 86, exp_sec_cd: 0, input_yn: "Y" },
    { acc_rel_id: 2, org_sec_cd: 90, incm_sec_cd: 2, acc_sec_cd: 82, item_sec_cd: 86, exp_sec_cd: 0, input_yn: "Y" },
  ],
};

beforeEach(() => {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    user_organ: [{ user_id: "u1", org_id: 10 }],
    ...SHARED,
    customer: [
      { cust_id: 1, org_id: null, name: "익명" },
      { cust_id: 100, org_id: 10, name: "복구 전 우리거래처" },
      { cust_id: 200, org_id: 11, name: "남의거래처" },
    ],
    acc_book: [
      { acc_book_id: 50, org_id: 10, cust_id: 100, content: "복구 전 우리 거래", acc_amt: 1 },
      { acc_book_id: 60, org_id: 11, cust_id: 200, content: "남의 거래", acc_amt: 9 },
    ],
    alarm: [{ year: "2026", org_id: 11, type: 9, chk_yn: "Y" }],
    col_organ: [{ org_id: 11, org_sec_cd: 1, org_name: "남의 취합기관" }],
    sum_rept: [{ sum_rept_id: 7, org_id: 11, org_name: "남의 총괄" }],
  });
});

function expectSharedTablesUntouched() {
  expect(h.fake.tables.codeset).toEqual(SHARED.codeset);
  expect(h.fake.tables.codevalue).toEqual(SHARED.codevalue);
  expect(h.fake.tables.acc_rel).toEqual(SHARED.acc_rel);
  for (const t of ["codeset", "codevalue", "acc_rel"]) {
    expect(h.fake.writesTo(t)).toEqual([]);
  }
}

describe.each(["overwrite", "skip", "merge"])("자료복구(%s) — 공용 코드표", (policy) => {
  it("codeset·codevalue·acc_rel 을 덮어쓰지도 지우지도 않는다", async () => {
    const res = await upload({ conflictPolicy: policy });
    expect(res.status).toBe(200);
    const json = await res.json();

    expectSharedTablesUntouched();
    for (const t of ["CODESET", "CODEVALUE", "ACC_REL"]) {
      expect(json.summary.report[t].imported).toBe(0);
    }
  });
});

describe("자료복구(overwrite) — 다른 기관 자료에 닿지 않는다", () => {
  it("대상 기관의 거래만 교체하고 다른 기관 거래는 그대로다", async () => {
    const res = await upload({ conflictPolicy: "overwrite" });
    expect(res.status).toBe(200);

    const mine = h.fake.tables.acc_book.filter((r) => r.org_id === 10);
    expect(mine.map((r) => r.content).sort()).toEqual(
      ["익명", "파일에 거래처 없음", "파일에 거래처 있음"].sort(),
    );
    // 파일의 ORG_ID(11)로 들어간 행이 없다 — 기관 11 은 원래 1건 그대로.
    expect(h.fake.tables.acc_book.filter((r) => r.org_id === 11)).toEqual([
      { acc_book_id: 60, org_id: 11, cust_id: 200, content: "남의 거래", acc_amt: 9 },
    ]);
  });

  it("파일에 없는 거래처 번호는 서버의 같은 번호 거래처(다른 기관)에 연결되지 않고 익명이 된다", async () => {
    const res = await upload({ conflictPolicy: "overwrite" });
    const json = await res.json();

    const byContent = (c: string) => h.fake.tables.acc_book.find((r) => r.org_id === 10 && r.content === c)!;
    const restored = h.fake.tables.customer.find((r) => r.name === "파일거래처")!;
    expect(restored.org_id).toBe(10); // 복구된 거래처는 대상 기관 소속
    expect(byContent("파일에 거래처 있음").cust_id).toBe(restored.cust_id);
    expect(byContent("파일에 거래처 없음").cust_id).toBe(1); // 200(남의거래처) 아님
    expect(byContent("익명").cust_id).toBe(1);
    expect((json.warnings as string[]).some((w) => w.includes("익명"))).toBe(true);

    // 다른 기관 거래처는 그대로
    expect(h.fake.tables.customer.find((r) => r.cust_id === 200)).toEqual({
      cust_id: 200, org_id: 11, name: "남의거래처",
    });
  });

  it("ALARM·COL_ORGAN·SUM_REPT 는 대상 기관으로 귀속되고 다른 기관 행은 그대로다", async () => {
    await upload({ conflictPolicy: "overwrite" });

    expect(h.fake.tables.alarm).toContainEqual({ year: "2026", org_id: 11, type: 9, chk_yn: "Y" });
    expect(h.fake.tables.alarm).toContainEqual({ year: "2026", org_id: 10, type: 1, chk_yn: "Y" });

    expect(h.fake.tables.col_organ).toContainEqual({ org_id: 11, org_sec_cd: 1, org_name: "남의 취합기관" });
    expect(h.fake.tables.col_organ).toContainEqual({ org_id: 10, org_sec_cd: 90, org_name: "파일의 취합기관" });

    expect(h.fake.tables.sum_rept).toContainEqual({ sum_rept_id: 7, org_id: 11, org_name: "남의 총괄" });
    const mine = h.fake.tables.sum_rept.filter((r) => r.org_id === 10);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ org_name: "파일의 총괄" });
    expect(mine[0].sum_rept_id).not.toBe(7); // 파일의 번호로 덮어쓰지 않는다
  });
});

describe("자료복구 — 인가", () => {
  it("소속되지 않은 기관으로는 복구할 수 없다(403) — 아무것도 바뀌지 않는다", async () => {
    const res = await upload({ orgId: "11", conflictPolicy: "overwrite" });
    expect(res.status).toBe(403);
    expect(h.fake.ops.filter((o) => o.op !== "select")).toEqual([]);
  });
});
