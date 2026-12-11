// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import type { NextRequest } from "next/server";
import initSqlJs from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import type { FakeSupabase, Row } from "@/__tests__/fake-supabase";

/**
 * /api/system/import-sqlite (자료복구)
 *  - 전 기관 공용 코드표·계정관계(codeset/codevalue/acc_rel)는 어떤 정책에서도 바뀌지 않는다.
 *  - 파일의 ORG_ID·CUST_ID 를 믿지 않는다: 다른 기관의 행·거래처에 닿지 않는다.
 *  - 쓰기가 하나라도 실패하면 넣던 것을 되돌리고 실패로 응답한다(일부만 반영된 채 ok 가 아니다).
 * 실제 sql.js 로 만든 .db 를 올리고, 실제 DB 의 제약(PK·유니크·FK)을 흉내 내는 인메모리
 * 대역(fake-supabase)의 상태로 검증한다.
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

type SqlJs = Awaited<ReturnType<typeof initSqlJs>>;
let SQL: SqlJs;

const ACC_BOOK_DDL = `CREATE TABLE ACC_BOOK (ACC_BOOK_ID INTEGER, ORG_ID INTEGER, INCM_SEC_CD INTEGER,
  ACC_SEC_CD INTEGER, ITEM_SEC_CD INTEGER, EXP_SEC_CD INTEGER, CUST_ID INTEGER,
  ACC_DATE TEXT, CONTENT TEXT, ACC_AMT INTEGER, RCP_YN TEXT);`;

/** 올리는 파일(기본): 코드표를 다르게 적고, 다른 기관 번호(11)·거래처 번호(200)를 가리킨다. */
const BASE_SQL = `
  CREATE TABLE CODESET (CS_ID INTEGER, CS_NAME TEXT);
  INSERT INTO CODESET VALUES (1, '파일의 코드셋'), (77, '파일에만 있는 코드셋');
  CREATE TABLE CODEVALUE (CV_ID INTEGER, CS_ID INTEGER, CV_NAME TEXT);
  INSERT INTO CODEVALUE VALUES (82, 10, '파일의 계정명'), (999, 10, '파일에만 있는 코드');
  CREATE TABLE ACC_REL (ACC_REL_ID INTEGER, ORG_SEC_CD INTEGER, INCM_SEC_CD INTEGER,
    ACC_SEC_CD INTEGER, ITEM_SEC_CD INTEGER, EXP_SEC_CD INTEGER, INPUT_YN TEXT);
  INSERT INTO ACC_REL VALUES (1, 90, 1, 82, 86, 0, 'N');
  CREATE TABLE ORGAN (ORG_ID INTEGER, ORG_SEC_CD INTEGER, ORG_NAME TEXT);
  INSERT INTO ORGAN VALUES (1, 90, '파일의 기관명');
  CREATE TABLE CUSTOMER (CUST_ID INTEGER, CUST_SEC_CD INTEGER, NAME TEXT, REG_NUM TEXT);
  INSERT INTO CUSTOMER VALUES (5, 63, '파일거래처', '900101');
  ${ACC_BOOK_DDL}
  INSERT INTO ACC_BOOK VALUES
    (1, 11, 1, 82, 86, 0, 5,    '20260601', '파일에 거래처 있음', 1000, 'N'),
    (2, 11, 2, 82, 86, 0, 200,  '20260602', '파일에 거래처 없음', 500,  'N'),
    (3, 11, 2, 82, 86, 0, -999, '20260603', '익명',               100,  'N');
  CREATE TABLE ACC_BOOK_BAK (BAK_ID INTEGER, WORK_KIND INTEGER, ACC_BOOK_ID INTEGER, ORG_ID INTEGER,
    CUST_ID INTEGER, CONTENT TEXT);
  INSERT INTO ACC_BOOK_BAK VALUES (1, 1, 1, 11, 5, '수정 전'), (2, 2, 60, 11, 5, '지운 거래');
  CREATE TABLE ACCBOOKSEND (ACC_BOOK_ID INTEGER, SEND_DATE TEXT);
  INSERT INTO ACCBOOKSEND VALUES (1, '20260610'), (60, '20260611');
  CREATE TABLE ESTATE (ESTATE_ID INTEGER, ORG_ID INTEGER, ESTATE_SEC_CD INTEGER, KIND TEXT);
  INSERT INTO ESTATE VALUES (3, 11, 40, '파일의 재산');
  CREATE TABLE OPINION (ORG_ID INTEGER, OPINION TEXT);
  INSERT INTO OPINION VALUES (11, '파일의 의견');
  CREATE TABLE ALARM (YEAR TEXT, ORG_ID INTEGER, TYPE INTEGER, CHK_YN TEXT);
  INSERT INTO ALARM VALUES ('2026', 11, 1, 'Y');
  CREATE TABLE COL_ORGAN (ORG_ID INTEGER, ORG_SEC_CD INTEGER, ORG_NAME TEXT);
  INSERT INTO COL_ORGAN VALUES (11, 90, '파일의 취합기관');
  CREATE TABLE SUM_REPT (SUM_REPT_ID INTEGER, ORG_ID INTEGER, ORG_NAME TEXT);
  INSERT INTO SUM_REPT VALUES (7, 11, '파일의 총괄');
`;

function makeDb(sql: string): Uint8Array {
  const db = new SQL.Database();
  db.run(sql);
  const bytes = db.export();
  db.close();
  return bytes;
}

let baseDb: Uint8Array;

beforeAll(async () => {
  const wasmBinary = readFileSync(
    path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
  );
  SQL = await initSqlJs({ wasmBinary });
  baseDb = makeDb(BASE_SQL);
});

function upload(fields: Record<string, unknown> = {}, bytes: Uint8Array = baseDb) {
  const file = {
    name: "backup.db",
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
  const all: Record<string, unknown> = { file, orgId: "10", conflictPolicy: "overwrite", ...fields };
  const request = { formData: async () => ({ get: (k: string) => all[k] ?? null }) };
  return POST(request as unknown as NextRequest);
}

const SHARED = {
  codeset: [
    { cs_id: 1, cs_name: "서버 코드셋" },
    { cs_id: 2, cs_name: "서버 코드셋2" },
  ],
  codevalue: [
    { cv_id: 40, cs_id: 2, cv_name: "재산구분" },
    { cv_id: 63, cs_id: 2, cv_name: "거래처구분" },
    { cv_id: 82, cs_id: 10, cv_name: "보조금" },
    { cv_id: 86, cs_id: 11, cv_name: "선거비용" },
    { cv_id: 90, cs_id: 2, cv_name: "기관구분" },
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
    organ: [
      { org_id: 10, org_sec_cd: 90, org_name: "우리 기관" },
      { org_id: 11, org_sec_cd: 90, org_name: "남의 기관" },
    ],
    customer: [
      { cust_id: 1, org_id: null, name: "익명", cust_sec_cd: 63 },
      { cust_id: 100, org_id: 10, name: "복구 전 우리거래처", cust_sec_cd: 63 },
      { cust_id: 200, org_id: 11, name: "남의거래처", cust_sec_cd: 63 },
    ],
    customer_addr: [
      { cust_id: 100, cust_seq: 1, addr: "복구 전 우리 주소" },
      { cust_id: 200, cust_seq: 1, addr: "남의 주소" },
    ],
    acc_book: [
      { acc_book_id: 50, org_id: 10, cust_id: 100, content: "복구 전 우리 거래", acc_amt: 1 },
      { acc_book_id: 60, org_id: 11, cust_id: 200, content: "남의 거래", acc_amt: 9 },
    ],
    acc_book_bak: [
      { bak_id: 5, org_id: 10, acc_book_id: 50, cust_id: 100, content: "복구 전 우리 이력" },
      { bak_id: 6, org_id: 11, acc_book_id: 60, cust_id: 200, content: "남의 이력" },
    ],
    accbooksend: [
      { acc_book_id: 50, send_date: "20260501" },
      { acc_book_id: 60, send_date: "20260502" },
    ],
    evidence_file: [{ file_id: 1, acc_book_id: 50, org_id: 10, file_name: "영수증.pdf" }],
    estate: [
      { estate_id: 1, org_id: 10, estate_sec_cd: 40, kind: "복구 전 우리 재산" },
      { estate_id: 2, org_id: 11, estate_sec_cd: 40, kind: "남의 재산" },
    ],
    opinion: [
      { org_id: 10, opinion: "복구 전 우리 의견", settled_at: "2026-01-01" },
      { org_id: 11, opinion: "남의 의견" },
    ],
    alarm: [
      { year: "2025", org_id: 10, type: 3, chk_yn: "N" },
      { year: "2026", org_id: 11, type: 9, chk_yn: "Y" },
    ],
    col_organ: [
      { id: 1, org_id: 10, org_sec_cd: 90, org_name: "복구 전 우리 취합기관" },
      { id: 2, org_id: 11, org_sec_cd: 1, org_name: "남의 취합기관" },
    ],
    sum_rept: [
      { sum_rept_id: 6, org_id: 10, org_name: "복구 전 우리 총괄" },
      { sum_rept_id: 7, org_id: 11, org_name: "남의 총괄" },
    ],
  });
});

/**
 * 전체 DB 상태(행 순서 무관). 복구 실패 뒤 "원래대로"인지 비교하는 데 쓴다.
 * 값이 NULL 인 컬럼은 뺀다 — 시드에 적지 않은 컬럼은 실제 DB 에서 NULL 이다.
 */
function dbState(): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const [table, rows] of Object.entries(h.fake.tables)) {
    if (rows.length === 0) continue;
    out[table] = rows
      .map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined)))
      .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  }
  return out;
}

const rowsOf = (table: string, orgId: number) =>
  (h.fake.tables[table] ?? []).filter((r) => r.org_id === orgId);
const bookByContent = (content: string) =>
  h.fake.tables.acc_book.find((r) => r.org_id === 10 && r.content === content)!;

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

    expect(json.ok).toBe(true);
    expectSharedTablesUntouched();
    for (const t of ["CODESET", "CODEVALUE", "ACC_REL"]) {
      expect(json.summary.report[t].imported).toBe(0);
    }
  });
});

describe("자료복구(overwrite) — 다른 기관 자료에 닿지 않는다", () => {
  it("대상 기관의 자료만 파일의 것으로 바뀌고 다른 기관 자료는 그대로다", async () => {
    const others = () => ({
      acc_book: rowsOf("acc_book", 11),
      acc_book_bak: rowsOf("acc_book_bak", 11),
      customer: rowsOf("customer", 11),
      estate: rowsOf("estate", 11),
      opinion: rowsOf("opinion", 11),
      organ: rowsOf("organ", 11),
      accbooksend: h.fake.tables.accbooksend.filter((r) => r.acc_book_id === 60),
      customer_addr: h.fake.tables.customer_addr.filter((r) => r.cust_id === 200),
    });
    const before = structuredClone(others());

    const res = await upload();
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);

    // 파일의 ORG_ID(11)로 들어간 행이 없다 — 기관 11 은 그대로.
    expect(others()).toEqual(before);

    // 기관 10 은 복구 전 자료가 남지 않고 파일의 자료만 있다.
    expect(rowsOf("acc_book", 10).map((r) => r.content).sort()).toEqual(
      ["익명", "파일에 거래처 없음", "파일에 거래처 있음"].sort(),
    );
    expect(rowsOf("customer", 10).map((r) => r.name)).toEqual(["파일거래처"]);
    expect(rowsOf("estate", 10).map((r) => r.kind)).toEqual(["파일의 재산"]);
    expect(rowsOf("acc_book_bak", 10).map((r) => r.content).sort()).toEqual(["수정 전", "지운 거래"]);
    expect(rowsOf("organ", 10)[0].org_name).toBe("파일의 기관명");
    // 의견은 이전 행을 비우고 파일의 행으로 — 이전의 결산확정 표시가 남지 않는다.
    expect(rowsOf("opinion", 10)).toHaveLength(1);
    expect(rowsOf("opinion", 10)[0]).toMatchObject({ opinion: "파일의 의견" });
    expect(rowsOf("opinion", 10)[0].settled_at).toBeUndefined();
    // 복구 전 거래처의 주소 이력·전송 이력도 함께 정리된다.
    expect(h.fake.tables.customer_addr.some((r) => r.cust_id === 100)).toBe(false);
    expect(h.fake.tables.accbooksend.some((r) => r.acc_book_id === 50)).toBe(false);
  });

  it("파일에 없는 거래처 번호는 서버의 같은 번호 거래처(다른 기관)에 연결되지 않고 익명이 된다", async () => {
    const res = await upload();
    const json = await res.json();

    const restored = h.fake.tables.customer.find((r) => r.name === "파일거래처")!;
    expect(restored.org_id).toBe(10); // 복구된 거래처는 대상 기관 소속
    expect(bookByContent("파일에 거래처 있음").cust_id).toBe(restored.cust_id);
    expect(bookByContent("파일에 거래처 없음").cust_id).toBe(1); // 200(남의거래처) 아님
    expect(bookByContent("익명").cust_id).toBe(1);
    expect((json.warnings as string[]).some((w) => w.includes("찾지 못해"))).toBe(true);
  });

  it("이력·전송 이력은 파일의 거래 번호를 서버 번호로 쓰지 않는다", async () => {
    await upload();

    const restoredBook = bookByContent("파일에 거래처 있음");
    const bak = rowsOf("acc_book_bak", 10);
    expect(bak.find((r) => r.content === "수정 전")!.acc_book_id).toBe(restoredBook.acc_book_id);
    // 파일의 60 은 서버에서 다른 기관(11)의 거래 번호다 — 그 번호로 잇지 않는다.
    expect(bak.find((r) => r.content === "지운 거래")!.acc_book_id).toBe(0);
    expect(h.fake.tables.accbooksend).toContainEqual({
      acc_book_id: restoredBook.acc_book_id, send_date: "20260610",
    });
    expect(h.fake.tables.accbooksend.filter((r) => r.acc_book_id === 60)).toEqual([
      { acc_book_id: 60, send_date: "20260502" },
    ]);
  });

  it("ALARM·SUM_REPT 는 대상 기관으로 귀속되고 다른 기관 행은 그대로다", async () => {
    await upload();

    expect(h.fake.tables.alarm).toContainEqual({ year: "2026", org_id: 11, type: 9, chk_yn: "Y" });
    expect(h.fake.tables.alarm).toContainEqual({ year: "2026", org_id: 10, type: 1, chk_yn: "Y" });

    expect(h.fake.tables.sum_rept).toContainEqual({ sum_rept_id: 7, org_id: 11, org_name: "남의 총괄" });
    const mine = rowsOf("sum_rept", 10);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ org_name: "파일의 총괄" });
    expect(mine[0].sum_rept_id).not.toBe(7); // 파일의 번호로 덮어쓰지 않는다
  });
});

describe("자료복구 — COL_ORGAN(취합기관)", () => {
  it("전체 교체는 대상 기관의 행을 파일의 행으로 바꾼다 — org_id 기준 upsert 를 쓰지 않는다", async () => {
    const res = await upload();
    expect(res.status).toBe(200);

    // col_organ.org_id 에는 고유 제약이 없다 → ON CONFLICT (org_id) 는 실제 DB 가 거부한다.
    expect(h.fake.ops.filter((o) => o.table === "col_organ" && o.op === "upsert")).toEqual([]);

    const mine = rowsOf("col_organ", 10);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ org_sec_cd: 90, org_name: "파일의 취합기관" });
    expect(h.fake.tables.col_organ).toContainEqual({
      id: 2, org_id: 11, org_sec_cd: 1, org_name: "남의 취합기관",
    });
  });

  it.each(["skip", "merge"])("%s 는 취합기관을 건드리지 않는다", async (policy) => {
    const before = structuredClone(h.fake.tables.col_organ);
    const res = await upload({ conflictPolicy: policy });
    const json = await res.json();

    expect(h.fake.tables.col_organ).toEqual(before);
    expect(json.summary.report.COL_ORGAN).toMatchObject({ imported: 0, skipped: 1 });
  });
});

describe("자료복구 — '익명' 거래처", () => {
  const ANON_SQL = `
    CREATE TABLE CUSTOMER (CUST_ID INTEGER, CUST_SEC_CD INTEGER, NAME TEXT, REG_NUM TEXT, TEL TEXT);
    INSERT INTO CUSTOMER VALUES
      (-999, 63, '익명', NULL, NULL),
      (3, 63, '익명', '9999', NULL),
      (7, 63, '익명', '800101', '010-1111-2222');
    CREATE TABLE CUSTOMER_ADDR (CUST_ID INTEGER, CUST_SEQ INTEGER, ADDR TEXT);
    INSERT INTO CUSTOMER_ADDR VALUES (7, 1, '기관이 적어 둔 주소');
    ${ACC_BOOK_DDL}
    INSERT INTO ACC_BOOK VALUES
      (1, 1, 1, 82, 86, 0, 7,    '20260601', '기관이 따로 둔 익명', 1000, 'N'),
      (2, 1, 1, 82, 86, 0, 3,    '20260602', '자리표시 익명',       500,  'N'),
      (3, 1, 2, 82, 86, 0, -999, '20260603', '표준 익명',           100,  'N');
  `;

  it("공용 익명이 이미 있어도 기관이 따로 둔 '익명' 거래처는 그 기관 거래처로 복구된다(주소 이력 포함)", async () => {
    const res = await upload({}, makeDb(ANON_SQL));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);

    // 공용 익명은 한 행 그대로 — 부분 유니크 인덱스(024)와 부딪히지 않는다.
    const shared = h.fake.tables.customer.filter((r) => r.org_id === null);
    expect(shared).toEqual([{ cust_id: 1, org_id: null, name: "익명", cust_sec_cd: 63 }]);

    const own = rowsOf("customer", 10);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ name: "익명", reg_num: "800101", tel: "010-1111-2222" });
    expect(h.fake.tables.customer_addr).toContainEqual({
      cust_id: own[0].cust_id, cust_seq: 1, addr: "기관이 적어 둔 주소",
    });
    expect(bookByContent("기관이 따로 둔 익명").cust_id).toBe(own[0].cust_id);
  });

  it("식별 정보가 없는 익명 행과 표준 익명(-999)은 새로 만들지 않고 공용 익명에 잇는다", async () => {
    const res = await upload({}, makeDb(ANON_SQL));
    const json = await res.json();

    expect(bookByContent("자리표시 익명").cust_id).toBe(1);
    expect(bookByContent("표준 익명").cust_id).toBe(1);
    expect(json.summary.report.CUSTOMER).toMatchObject({ imported: 1, skipped: 2 });
    // 파일에 있는 거래처다 — "찾지 못해 익명으로" 경고 대상이 아니다.
    expect((json.warnings as string[]).some((w) => w.includes("찾지 못해"))).toBe(false);
  });
});

describe("자료복구 — 실패하면 되돌리고 실패로 응답한다", () => {
  const withCustomer = (custSecCd: number, extra = "") => `
    CREATE TABLE ORGAN (ORG_ID INTEGER, ORG_SEC_CD INTEGER, ORG_NAME TEXT);
    INSERT INTO ORGAN VALUES (1, 90, '파일의 기관명');
    CREATE TABLE CUSTOMER (CUST_ID INTEGER, CUST_SEC_CD INTEGER, NAME TEXT, REG_NUM TEXT);
    INSERT INTO CUSTOMER VALUES (5, 63, '정상 거래처', '900101'), (6, ${custSecCd}, '둘째 거래처', '900102');
    ${ACC_BOOK_DDL}
    INSERT INTO ACC_BOOK VALUES
      (1, 1, 1, 82, 86, 0, 5, '20260601', '첫 거래', 1000, 'N'),
      (2, 1, 2, 82, 86, 0, 6, '20260602', '둘째 거래', 500, 'N');
    CREATE TABLE OPINION (ORG_ID INTEGER, OPINION TEXT);
    INSERT INTO OPINION VALUES (1, '파일의 의견');
    CREATE TABLE ALARM (YEAR TEXT, ORG_ID INTEGER, TYPE INTEGER, CHK_YN TEXT);
    INSERT INTO ALARM VALUES ('2025', 1, 8, 'N');
    ${extra}
  `;

  it("거래처가 코드 FK 에 걸리면(없는 구분코드) 아무것도 바뀌지 않고 422 로 원인을 알린다", async () => {
    const before = dbState();

    const res = await upload({}, makeDb(withCustomer(777)));
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("RESTORE_ROLLED_BACK");
    expect(json.error.message).toContain("기존 자료는 그대로");
    expect(json.error.details).toMatchObject({ table: "CUSTOMER", row: "CUST_ID=6", rolledBack: true });
    expect(json.error.details.reason).toContain("cust_sec_cd");

    // 먼저 들어간 정상 거래처·기관정보까지 되돌려졌다. 증빙 연결도 그대로다.
    expect(dbState()).toEqual(before);
  });

  it("재산이 코드 FK 에 걸리면 앞서 넣은 거래·거래처·이력까지 모두 되돌린다", async () => {
    const before = dbState();
    const sql = withCustomer(63, `
      CREATE TABLE ACC_BOOK_BAK (BAK_ID INTEGER, WORK_KIND INTEGER, ACC_BOOK_ID INTEGER, ORG_ID INTEGER, CUST_ID INTEGER);
      INSERT INTO ACC_BOOK_BAK VALUES (1, 1, 1, 1, 5);
      CREATE TABLE ACCBOOKSEND (ACC_BOOK_ID INTEGER, SEND_DATE TEXT);
      INSERT INTO ACCBOOKSEND VALUES (1, '20260610');
      CREATE TABLE ESTATE (ESTATE_ID INTEGER, ORG_ID INTEGER, ESTATE_SEC_CD INTEGER, KIND TEXT);
      INSERT INTO ESTATE VALUES (1, 1, 40, '정상 재산'), (2, 1, 4040, '없는 코드의 재산');
    `);

    const res = await upload({}, makeDb(sql));
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.ok).toBe(false);
    expect(json.error.details).toMatchObject({ table: "ESTATE", rolledBack: true });
    expect(dbState()).toEqual(before);
  });

  it("거래 삽입 도중 DB 오류가 나면 되돌리고 500 으로 응답한다 — ok:true 가 아니다", async () => {
    const before = dbState();
    let inserts = 0;
    h.fake.failOn(
      (op) => op.table === "acc_book" && op.op === "insert" && ++inserts === 2,
      { message: "connection reset" },
    );

    const res = await upload({}, makeDb(withCustomer(63)));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("RESTORE_ROLLED_BACK");
    expect(json.error.details).toMatchObject({ table: "ACC_BOOK", row: "ACC_BOOK_ID=2" });
    expect(dbState()).toEqual(before);
  });

  it("이전 자료를 지우기 시작하지 못했으면 새로 넣은 것을 되돌린다", async () => {
    const before = dbState();
    h.fake.failOn(
      (op) => op.table === "acc_book" && op.op === "delete",
      { message: "statement timeout" },
    );

    const res = await upload({}, makeDb(withCustomer(63)));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.error.code).toBe("RESTORE_ROLLED_BACK");
    expect(dbState()).toEqual(before);
  });

  it("되돌리기까지 실패하면 '확인 필요'로 알린다(RESTORE_INCOMPLETE)", async () => {
    h.fake.failOn(
      (op) => op.table === "customer" && op.op === "delete",
      { message: "connection reset" },
    );

    const res = await upload({}, makeDb(withCustomer(777)));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("RESTORE_INCOMPLETE");
    expect(json.error.details.rolledBack).toBe(false);
    expect(json.error.details.rollbackFailures).toHaveLength(1);
  });

  it("이전 자료를 일부만 지웠으면 성공으로 응답하지 않는다(RESTORE_INCOMPLETE)", async () => {
    h.fake.failOn(
      (op) => op.table === "estate" && op.op === "delete",
      { message: "statement timeout" },
    );

    const res = await upload({}, makeDb(withCustomer(63)));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("RESTORE_INCOMPLETE");
    expect(json.error.details.cleanupFailures).toHaveLength(1);
    // 새 거래는 들어가 있고, 지우지 못한 이전 재산이 남아 있다.
    expect(rowsOf("acc_book", 10).map((r) => r.content).sort()).toEqual(["둘째 거래", "첫 거래"]);
    expect(rowsOf("estate", 10).map((r) => r.kind)).toEqual(["복구 전 우리 재산"]);
  });

  it("skip 에서 기관정보 갱신이 실패하면 실패로 응답한다", async () => {
    const before = dbState();
    h.fake.failOn((op) => op.table === "opinion" && op.op === "upsert", { message: "deadlock" });

    const res = await upload({ conflictPolicy: "skip" }, makeDb(withCustomer(63)));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.ok).toBe(false);
    expect(dbState()).toEqual(before); // 먼저 바꾼 기관명도 되돌려졌다
  });
});

describe("자료복구 — 이전 자료 정리", () => {
  it("서버 행 한도보다 기존 행이 많아도 이전 거래가 남지 않는다", async () => {
    h.fake.tables.acc_book.push(
      ...[51, 52, 53, 54, 55].map((id) => ({
        acc_book_id: id, org_id: 10, cust_id: 100, content: `복구 전 거래 ${id}`, acc_amt: 1,
      })),
    );
    h.fake.maxRows = 2;

    const res = await upload();
    expect(res.status).toBe(200);

    expect(rowsOf("acc_book", 10).map((r) => r.content).sort()).toEqual(
      ["익명", "파일에 거래처 없음", "파일에 거래처 있음"].sort(),
    );
  });

  it("다른 기관 장부가 쓰는 이전 거래처는 지우지 않고 남기며 알린다", async () => {
    // 기관 11 의 거래가 기관 10 의 거래처(100)를 참조한다 — 지우면 FK 로 거부된다.
    h.fake.tables.acc_book.push({ acc_book_id: 61, org_id: 11, cust_id: 100, content: "남의 거래 2", acc_amt: 2 });

    const res = await upload();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(rowsOf("customer", 10).map((r) => r.name).sort()).toEqual(["복구 전 우리거래처", "파일거래처"]);
    expect(h.fake.tables.customer_addr).toContainEqual({ cust_id: 100, cust_seq: 1, addr: "복구 전 우리 주소" });
    expect(h.fake.tables.acc_book.find((r) => r.acc_book_id === 61)!.cust_id).toBe(100);
    expect((json.warnings as string[]).some((w) => w.includes("다른 사용기관"))).toBe(true);
  });

  it("전체 교체에 성공하면 이전 거래에 붙어 있던 증빙 연결은 거래와 함께 지워진다", async () => {
    await upload();
    expect(h.fake.tables.evidence_file ?? []).toEqual([]);
  });
});

describe("자료복구 — ALARM 키 겹침", () => {
  it("파일의 서로 다른 기관 행이 대상 기관에서 같은 키가 되면 마지막 행 하나로 합친다", async () => {
    const sql = `
      CREATE TABLE ALARM (YEAR TEXT, ORG_ID INTEGER, TYPE INTEGER, CHK_YN TEXT);
      INSERT INTO ALARM VALUES ('2026', 1, 1, 'Y'), ('2026', 2, 2, 'Y');
    `;
    const res = await upload({}, makeDb(sql));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(rowsOf("alarm", 10).filter((r) => r.year === "2026")).toEqual([
      { year: "2026", org_id: 10, type: 2, chk_yn: "Y" },
    ]);
    expect(json.summary.report.ALARM).toEqual({ imported: 1, skipped: 1 });
  });
});

describe("자료복구 — 인가", () => {
  it("소속되지 않은 기관으로는 복구할 수 없다(403) — 아무것도 바뀌지 않는다", async () => {
    const res = await upload({ orgId: "11" });
    expect(res.status).toBe(403);
    expect(h.fake.ops.filter((o) => o.op !== "select")).toEqual([]);
  });
});
