// @vitest-environment node
import { describe, it, expect, beforeAll, vi } from "vitest";
import { NextRequest } from "next/server";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/system/import-sqlite (자료복구) — 지우기 전 사전 검사.
 *
 * 복구는 공용 코드표를 쓰지 않는다. 그래서 파일이 쓰는 코드가 서버 코드표에 없으면 거래처·재산이
 * FK 로 거부돼, 거래는 익명으로 바뀌고 재산은 빠진 채 200 이 나왔다(거래의 계정·과목은 알아볼 수
 * 없는 코드로 들어갔다). 이제는 아무것도 지우지 않고 422 로 멈추고 빠진 코드를 알려 준다.
 * 익명 거래처 행에 실린 내용이 사라지는 파일도 같다.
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
import { GET as EXPORT } from "../export-sqlite/route";

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await initSqlJs({
    wasmBinary: readFileSync(path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm")),
  });
});

function makeDb(sql: string): Uint8Array {
  const db = new SQL.Database();
  db.run(sql);
  const bytes = db.export();
  db.close();
  return bytes;
}

function restore(bytes: Uint8Array, fields: Record<string, unknown> = {}) {
  const file = {
    name: "backup.db",
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
  const all: Record<string, unknown> = { file, orgId: "10", conflictPolicy: "overwrite", ...fields };
  const request = { formData: async () => ({ get: (k: string) => all[k] ?? null }) };
  return POST(request as unknown as NextRequest);
}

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

const BACKUP_CODES = [
  { cv_id: 777, cs_id: 2, cv_name: "이전 거래처 구분", cv_order: 3 },
  { cv_id: 778, cs_id: 2, cv_name: "이전 재산 구분", cv_order: 4 },
];

/**
 * 대상 서버의 상태. 기관 10 에는 복구 전 자료(거래처·주소 이력·거래·이력·재산·의견)가 있다.
 * withBackupCodes=false 면 백업 파일이 쓰는 코드(777·778)가 코드표에 없다.
 */
function seedTarget(withBackupCodes: boolean, over: Record<string, unknown[]> = {}) {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    user_organ: [{ user_id: "u1", org_id: 10 }],
    codeset: [{ cs_id: 2, cs_name: "구분" }],
    codevalue: [
      { cv_id: 1, cs_id: 2, cv_name: "계정·과목", cv_order: 0 },
      { cv_id: 50, cs_id: 2, cv_name: "기관구분", cv_order: 1 },
      { cv_id: 63, cs_id: 2, cv_name: "거래처구분", cv_order: 2 },
      ...(withBackupCodes ? BACKUP_CODES : []),
    ],
    organ: [organ(10, "우리기관")],
    customer: [
      { cust_id: 1, cust_sec_cd: 63, name: "익명", reg_num: "9999", org_id: null },
      { cust_id: 8, cust_sec_cd: 63, name: "복구 전 거래처", reg_num: "123456", org_id: 10 },
    ],
    customer_addr: [{ cust_id: 8, cust_seq: 1, addr: "복구 전 주소" }],
    acc_book: [{
      acc_book_id: 9, org_id: 10, cust_id: 8, incm_sec_cd: 1, acc_sec_cd: 1, item_sec_cd: 1, exp_sec_cd: 0,
      acc_date: "20260201", content: "복구 전 거래", acc_amt: 100, rcp_yn: "N",
    }],
    acc_book_bak: [{ bak_id: 3, org_id: 10, acc_book_id: 9, cust_id: 8, content: "복구 전 이력" }],
    accbooksend: [{ acc_book_id: 9, send_date: "20260210" }],
    estate: [{ estate_id: 12, org_id: 10, estate_sec_cd: 63, kind: "복구 전 재산" }],
    opinion: [{ org_id: 10, opinion: "복구 전 의견" }],
    ...over,
  });
}

/** 지금 상태 전체의 사본 — "아무것도 바뀌지 않았다"를 상태로 본다. */
const snapshot = () => structuredClone(h.fake.tables);
const writes = () => h.fake.ops.filter((o) => o.op !== "select");

/** 422 응답이면 복구 전 상태 그대로이고 쓰기 요청이 하나도 없었는지 확인하고 본문을 돌려준다. */
async function expectBlockedUnchanged(res: Response, before: ReturnType<typeof snapshot>) {
  expect(res.status).toBe(422);
  const json = await res.json();
  expect(json.ok).toBeUndefined();
  expect(json.error.code).toBe("PARITY-008");
  expect(json.error.message).toContain("복구를 시작하지 않았습니다");
  expect(h.fake.tables).toEqual(before);
  expect(writes()).toEqual([]);
  return json.error as { message: string; details: Record<string, unknown> };
}

const bookByContent = (content: string) => h.fake.tables.acc_book.find((r) => r.content === content);
const customerOf = (content: string) =>
  h.fake.tables.customer.find((r) => r.cust_id === bookByContent(content)?.cust_id);

/** 코드 777(거래처)·778(재산)을 쓰는 백업 파일. 파일의 코드표에는 그 이름이 적혀 있다. */
const FILE_WITH_BACKUP_CODES = `
  CREATE TABLE CODEVALUE (CV_ID INTEGER, CS_ID INTEGER, CV_NAME TEXT);
  INSERT INTO CODEVALUE VALUES (50, 2, '기관구분'), (63, 2, '거래처구분'),
    (777, 2, '이전 거래처 구분'), (778, 2, '이전 재산 구분');
  CREATE TABLE ORGAN (ORG_ID INTEGER, ORG_SEC_CD INTEGER, ORG_NAME TEXT);
  INSERT INTO ORGAN VALUES (1, 50, '파일의 기관명');
  CREATE TABLE CUSTOMER (CUST_ID INTEGER, CUST_SEC_CD INTEGER, NAME TEXT, REG_NUM TEXT, TEL TEXT);
  INSERT INTO CUSTOMER VALUES (-999, 63, '익명', '', ''), (5, 777, '백업 거래처', '900101', ''),
    (6, 777, '백업 거래처2', '900102', '');
  CREATE TABLE CUSTOMER_ADDR (CUST_ID INTEGER, CUST_SEQ INTEGER, ADDR TEXT);
  INSERT INTO CUSTOMER_ADDR VALUES (5, 1, '백업 주소');
  CREATE TABLE ACC_BOOK (ACC_BOOK_ID INTEGER, ORG_ID INTEGER, INCM_SEC_CD INTEGER, ACC_SEC_CD INTEGER,
    ITEM_SEC_CD INTEGER, EXP_SEC_CD INTEGER, CUST_ID INTEGER, ACC_DATE TEXT, CONTENT TEXT,
    ACC_AMT INTEGER, RCP_YN TEXT);
  INSERT INTO ACC_BOOK VALUES (1, 1, 1, 1, 1, 0, 5, '20260601', '백업 거래', 1000, 'N');
  CREATE TABLE ESTATE (ESTATE_ID INTEGER, ORG_ID INTEGER, ESTATE_SEC_CD INTEGER, KIND TEXT);
  INSERT INTO ESTATE VALUES (3, 1, 778, '백업 재산');
`;

describe("자료복구 사전 검사 — 파일이 쓰는 참조 코드", () => {
  it("코드표에 없는 코드를 쓰는 파일은 아무것도 지우지 않고 422 — 빠진 코드와 안내를 돌려준다", async () => {
    seedTarget(false);
    const before = snapshot();

    const error = await expectBlockedUnchanged(await restore(makeDb(FILE_WITH_BACKUP_CODES)), before);

    expect(error.details.missingCodes).toEqual([
      { cv_id: 777, cv_name: "이전 거래처 구분", usedBy: [{ table: "CUSTOMER", column: "CUST_SEC_CD", rows: 2 }] },
      { cv_id: 778, cv_name: "이전 재산 구분", usedBy: [{ table: "ESTATE", column: "ESTATE_SEC_CD", rows: 1 }] },
    ]);
    // 화면은 message 만 보여 준다 — 빠진 코드와 "관리자가 코드표를 먼저" 안내가 문장에 들어 있다.
    expect(error.message).toContain("777(이전 거래처 구분) — 거래처 2건");
    expect(error.message).toContain("778(이전 재산 구분) — 재산 1건");
    expect(error.message).toContain("관리자가 코드표에 이 코드를 먼저 등록한 뒤 다시 복구하세요");
    // 복구 전 자료가 그대로다(거래처가 익명으로 바뀌지도, 재산이 빠지지도 않았다).
    expect(customerOf("복구 전 거래")?.name).toBe("복구 전 거래처");
    expect(h.fake.tables.estate.map((r) => r.kind)).toEqual(["복구 전 재산"]);
  });

  it("관리자가 코드표를 맞춘 뒤에는 같은 파일이 그대로 복구된다 — 거래처 연결과 재산이 유지된다", async () => {
    seedTarget(true);
    const codevalueBefore = structuredClone(h.fake.tables.codevalue);

    const res = await restore(makeDb(FILE_WITH_BACKUP_CODES));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.ok).toBe(true);
    expect(json.warnings).toEqual([]);
    expect(customerOf("백업 거래")).toMatchObject({ name: "백업 거래처", cust_sec_cd: 777, org_id: 10 });
    expect(h.fake.tables.estate.map((r) => [r.kind, r.estate_sec_cd, r.org_id])).toEqual([["백업 재산", 778, 10]]);
    expect(h.fake.tables.customer_addr).toEqual([
      { cust_id: customerOf("백업 거래")!.cust_id, cust_seq: 1, addr: "백업 주소" },
    ]);
    expect(json.summary.report.CUSTOMER).toEqual({ imported: 2, skipped: 0 });
    expect(json.summary.report.ESTATE).toEqual({ imported: 1, skipped: 0 });
    // 복구는 여전히 공용 코드표를 쓰지 않는다.
    expect(h.fake.tables.codevalue).toEqual(codevalueBefore);
    expect(h.fake.writesTo("codevalue")).toEqual([]);
  });

  it("미리보기(dryRun)는 200 으로 같은 사유를 경고에 보여 주고 아무것도 쓰지 않는다", async () => {
    seedTarget(false);
    const before = snapshot();

    const res = await restore(makeDb(FILE_WITH_BACKUP_CODES), { dryRun: "true" });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.summary.dryRun).toBe(true);
    expect(json.warnings).toHaveLength(1);
    expect(json.warnings[0]).toContain("777(이전 거래처 구분)");
    expect(json.warnings[0]).toContain("관리자가 코드표에 이 코드를 먼저 등록");
    expect(h.fake.tables).toEqual(before);
    expect(writes()).toEqual([]);
  });

  it.each(["skip", "merge"])("거래 유지(%s)는 거래처·재산을 쓰지 않으므로 그 코드가 없어도 막지 않는다", async (policy) => {
    seedTarget(false);

    const res = await restore(makeDb(FILE_WITH_BACKUP_CODES), { conflictPolicy: policy });
    expect(res.status).toBe(200);

    expect((await res.json()).ok).toBe(true);
    expect(customerOf("복구 전 거래")?.name).toBe("복구 전 거래처");
    expect(h.fake.tables.organ[0].org_name).toBe("파일의 기관명");
  });

  it.each(["overwrite", "skip", "merge"])("기관 구분코드가 코드표에 없으면 %s 도 422 — 기관정보는 어느 정책에서나 쓴다", async (policy) => {
    seedTarget(true);
    const before = snapshot();
    const file = makeDb(`
      CREATE TABLE ORGAN (ORG_ID INTEGER, ORG_SEC_CD INTEGER, ORG_NAME TEXT);
      INSERT INTO ORGAN VALUES (1, 555, '없는 구분의 기관');
    `);

    const error = await expectBlockedUnchanged(await restore(file, { conflictPolicy: policy }), before);

    expect(error.details.missingCodes).toEqual([
      { cv_id: 555, cv_name: null, usedBy: [{ table: "ORGAN", column: "ORG_SEC_CD", rows: 1 }] },
    ]);
    expect(error.message).toContain("555 — 기관정보 1건");
  });

  it("거래의 계정·과목 코드가 코드표에 없으면 422 — FK 가 없어 들어가기는 하지만 알아볼 수 없는 코드다", async () => {
    seedTarget(true);
    const before = snapshot();
    const file = makeDb(`
      CREATE TABLE CODEVALUE (CV_ID INTEGER, CS_ID INTEGER, CV_NAME TEXT);
      INSERT INTO CODEVALUE VALUES (901, 10, '새 계정'), (902, 11, '새 과목');
      CREATE TABLE ACC_BOOK (ACC_BOOK_ID INTEGER, ORG_ID INTEGER, INCM_SEC_CD INTEGER, ACC_SEC_CD INTEGER,
        ITEM_SEC_CD INTEGER, EXP_SEC_CD INTEGER, EXP_TYPE_CD INTEGER, CUST_ID INTEGER, ACC_DATE TEXT,
        CONTENT TEXT, ACC_AMT INTEGER, RCP_YN TEXT);
      INSERT INTO ACC_BOOK VALUES
        (1, 1, 1, 901, 902, -1, -1,  -999, '20260601', '새 계정의 수입', 1000, 'N'),
        (2, 1, 2, 901, 1,   -1, 118, -999, '20260602', '새 계정의 지출', 500,  'N'),
        (3, 1, 2, 1,   0,   0,  -1,  -999, '20260603', '과목 없음',      100,  'N');
    `);

    const error = await expectBlockedUnchanged(await restore(file), before);

    // 수입·지출 구분(2)·지출유형(118)·"없음" 표시(0, -1)는 코드표 참조가 아니라 보지 않는다.
    expect(error.details.missingCodes).toEqual([
      { cv_id: 901, cv_name: "새 계정", usedBy: [{ table: "ACC_BOOK", column: "ACC_SEC_CD", rows: 2 }] },
      { cv_id: 902, cv_name: "새 과목", usedBy: [{ table: "ACC_BOOK", column: "ITEM_SEC_CD", rows: 1 }] },
    ]);
    expect(error.message).toContain("901(새 계정) — 거래(계정) 2건");
    expect(error.message).toContain("902(새 과목) — 거래(과목) 1건");
  });

  it("공용 익명이 없는데 익명의 구분코드도 없으면 422 — 익명을 만들 수 없으면 지우기 전에 멈춘다", async () => {
    seedTarget(true, {
      codevalue: [
        { cv_id: 1, cs_id: 2, cv_name: "계정·과목", cv_order: 0 },
        { cv_id: 50, cs_id: 2, cv_name: "기관구분", cv_order: 1 },
        ...BACKUP_CODES,
      ],
      customer: [{ cust_id: 8, cust_sec_cd: 777, name: "복구 전 거래처", org_id: 10 }],
      estate: [{ estate_id: 12, org_id: 10, estate_sec_cd: 778, kind: "복구 전 재산" }],
    });
    const before = snapshot();

    const error = await expectBlockedUnchanged(await restore(makeDb(FILE_WITH_BACKUP_CODES)), before);

    expect(error.details.missingCodes).toEqual([
      { cv_id: 63, cv_name: "거래처구분", usedBy: [{ table: "CUSTOMER(공용 익명)", column: "CUST_SEC_CD", rows: 1 }] },
    ]);
    expect(error.message).toContain("63(거래처구분) — 공용 익명 거래처 1건");
  });
});

/** 리뷰 보고서의 재현 조건 — 코드 777·778 을 쓰는 기관을 백업한 파일. */
async function exportFromSource(): Promise<Uint8Array> {
  seedTarget(true, {
    customer: [
      { cust_id: 1, cust_sec_cd: 63, name: "익명", reg_num: "9999", org_id: null },
      { cust_id: 8, cust_sec_cd: 777, name: "백업 거래처", reg_num: "123456", org_id: 10 },
    ],
    customer_addr: [],
    acc_book: [{
      acc_book_id: 9, org_id: 10, cust_id: 8, incm_sec_cd: 1, acc_sec_cd: 1, item_sec_cd: 1, exp_sec_cd: 0,
      acc_date: "20260201", content: "백업 거래", acc_amt: 100, rcp_yn: "N",
    }],
    acc_book_bak: [],
    accbooksend: [],
    estate: [{
      estate_id: 12, org_id: 10, estate_sec_cd: 778, kind: "비품", qty: 1, content: "내용", amt: 100, remark: "비고",
    }],
    opinion: [],
  });
  const res = await EXPORT(new NextRequest("http://t/api/system/export-sqlite?orgId=10"));
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

describe("자료복구 사전 검사 — 백업 → 복구 왕복(리뷰 재현 조건)", () => {
  it("대상 코드표에 백업의 코드가 없으면 422 — 거래처가 익명으로 바뀌거나 재산이 빠진 채 200 이 되지 않는다", async () => {
    const backup = await exportFromSource();
    seedTarget(false);
    const before = snapshot();

    const error = await expectBlockedUnchanged(await restore(backup), before);

    expect((error.details.missingCodes as Array<{ cv_id: number }>).map((m) => m.cv_id)).toEqual([777, 778]);
    expect(customerOf("복구 전 거래")?.name).toBe("복구 전 거래처");
    expect(h.fake.tables.estate).toHaveLength(1);
  });

  it("대상 코드표에 그 코드가 있으면 백업한 그대로 복구된다", async () => {
    const backup = await exportFromSource();
    seedTarget(true);

    const res = await restore(backup);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.ok).toBe(true);
    expect(json.warnings).toEqual([]);
    expect(customerOf("백업 거래")).toMatchObject({ name: "백업 거래처", cust_sec_cd: 777 });
    expect(h.fake.tables.estate.map((r) => [r.kind, r.estate_sec_cd])).toEqual([["비품", 778]]);
    // 공용 익명은 한 행 그대로다(파일의 익명 행으로 새로 만들거나 고치지 않는다).
    expect(h.fake.tables.customer.filter((r) => r.name === "익명")).toEqual([
      { cust_id: 1, cust_sec_cd: 63, name: "익명", reg_num: "9999", org_id: null },
    ]);
  });
});

const ANON_DDL = `
  CREATE TABLE ORGAN (ORG_ID INTEGER, ORG_SEC_CD INTEGER, ORG_NAME TEXT);
  INSERT INTO ORGAN VALUES (1, 50, '파일의 기관명');
  CREATE TABLE CUSTOMER (CUST_ID INTEGER, CUST_SEC_CD INTEGER, NAME TEXT, REG_NUM TEXT, TEL TEXT);
  CREATE TABLE CUSTOMER_ADDR (CUST_ID INTEGER, CUST_SEQ INTEGER, ADDR TEXT);
  CREATE TABLE ACC_BOOK (ACC_BOOK_ID INTEGER, ORG_ID INTEGER, INCM_SEC_CD INTEGER, ACC_SEC_CD INTEGER,
    ITEM_SEC_CD INTEGER, EXP_SEC_CD INTEGER, CUST_ID INTEGER, ACC_DATE TEXT, CONTENT TEXT,
    ACC_AMT INTEGER, RCP_YN TEXT);
  INSERT INTO ACC_BOOK VALUES
    (1, 1, 1, 1, 1, 0, 7,    '20260601', '익명 거래처(번호 7)', 1000, 'N'),
    (2, 1, 1, 1, 1, 0, -999, '20260602', '표준 익명',           500,  'N');
`;

describe("자료복구 — 파일의 익명 거래처", () => {
  it("내용 없는 익명 행은 새로 만들지 않고 공용 익명에 잇는다 — 잘못된 '찾지 못해' 경고도 없다", async () => {
    seedTarget(false);
    const file = makeDb(`${ANON_DDL}
      INSERT INTO CUSTOMER VALUES (-999, 63, '익명', '', ''), (7, 63, '익명', '9999', '');
    `);

    const res = await restore(file);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(bookByContent("익명 거래처(번호 7)")?.cust_id).toBe(1);
    expect(bookByContent("표준 익명")?.cust_id).toBe(1);
    expect(h.fake.tables.customer).toEqual([
      { cust_id: 1, cust_sec_cd: 63, name: "익명", reg_num: "9999", org_id: null },
    ]);
    expect(h.fake.ops.filter((o) => o.table === "customer" && o.op === "insert")).toEqual([]);
    expect(json.warnings).toEqual([]);
    expect(json.summary.report.CUSTOMER).toEqual({ imported: 0, skipped: 0 });
  });

  it("익명 행에 연락처가 있으면 422 — 공용 익명으로 이으면 사라지는 내용이다", async () => {
    seedTarget(false);
    const before = snapshot();
    const file = makeDb(`${ANON_DDL}
      INSERT INTO CUSTOMER VALUES (7, 63, '익명', '9999', '02-000-0000');
    `);

    const error = await expectBlockedUnchanged(await restore(file), before);

    expect(error.details.anonymousCustomersWithDetails).toEqual([{ cust_id: 7, addrRows: 0 }]);
    expect(error.message).toContain("파일의 거래처 번호: 7");
    expect(JSON.stringify(error)).not.toContain("02-000-0000"); // 응답에 개인정보를 싣지 않는다
  });

  it("익명 행에 주소 이력이 있으면 422", async () => {
    seedTarget(false);
    const before = snapshot();
    const file = makeDb(`${ANON_DDL}
      INSERT INTO CUSTOMER VALUES (7, 63, '익명', '9999', '');
      INSERT INTO CUSTOMER_ADDR VALUES (7, 1, '어느 길 1');
    `);

    const error = await expectBlockedUnchanged(await restore(file), before);

    expect(error.details.anonymousCustomersWithDetails).toEqual([{ cust_id: 7, addrRows: 1 }]);
  });

  it("거래 유지(skip)는 거래처를 쓰지 않으므로 익명 행의 내용 때문에 막지 않는다", async () => {
    seedTarget(false);
    const file = makeDb(`${ANON_DDL}
      INSERT INTO CUSTOMER VALUES (7, 63, '익명', '9999', '02-000-0000');
    `);

    const res = await restore(file, { conflictPolicy: "skip" });
    expect(res.status).toBe(200);
    expect(customerOf("복구 전 거래")?.name).toBe("복구 전 거래처");
  });
});

/**
 * 자체 백업(지금 상태를 백업해 같은 서버에 복구)은 사전 검사에 걸리지 않아야 한다 — 기준 브랜치와
 * 같은 결과(200, 거래처 연결·내용 보존). 파일에는 거래처의 소속 기관이 없으므로 공용 익명은
 * 번호(≤ 0)와 정확한 이름('익명')으로만 가린다.
 */
const book = (custId: number, content: string) => ({
  acc_book_id: 9, org_id: 10, cust_id: custId, incm_sec_cd: 1, acc_sec_cd: 1, item_sec_cd: 1, exp_sec_cd: 0,
  acc_date: "20260201", content, acc_amt: 100, rcp_yn: "N",
});
const SHARED_ANON = { cust_id: 1, cust_sec_cd: 63, name: "익명", reg_num: "9999", org_id: null };

/** over 로 덮어쓴 상태를 만들고 그 상태를 백업한 파일을 돌려준다(상태는 그대로 둔다). */
async function selfBackup(over: Record<string, unknown[]>): Promise<{ bytes: Uint8Array; rows: (sql: string) => unknown[][] }> {
  seedTarget(true, { acc_book_bak: [], accbooksend: [], opinion: [], estate: [], ...over });
  const res = await EXPORT(new NextRequest("http://t/api/system/export-sqlite?orgId=10"));
  expect(res.status).toBe(200);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const db = new SQL.Database(bytes);
  return { bytes, rows: (sql) => db.exec(sql)[0]?.values ?? [] };
}

describe("자료복구 사전 검사 — 자체 백업을 막지 않는다", () => {
  const withSharedAddress = {
    customer: [SHARED_ANON],
    customer_addr: [{ cust_id: 1, cust_seq: 1, addr: "공용 익명의 주소" }],
    acc_book: [book(1, "익명 거래")],
  };

  it("공용 익명에 이미 있는 주소 이력이 실린 백업은 그대로 복구된다 — 주소 이력과 연결이 유지된다", async () => {
    const { bytes, rows } = await selfBackup(withSharedAddress);
    // 파일에 공용 익명(양수 번호)과 그 주소 이력이 실제로 실려 있다(갈리는 조건).
    expect(rows("SELECT CUST_ID, NAME FROM CUSTOMER WHERE CUST_ID > 0")).toEqual([[1, "익명"]]);
    expect(rows("SELECT CUST_ID, CUST_SEQ, ADDR FROM CUSTOMER_ADDR")).toEqual([[1, 1, "공용 익명의 주소"]]);

    const res = await restore(bytes);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.ok).toBe(true);
    expect(json.warnings).toEqual([]); // 싣지 않은 익명 주소 이력을 "빠진 행"으로 알리지 않는다
    expect(h.fake.tables.customer_addr).toEqual([{ cust_id: 1, cust_seq: 1, addr: "공용 익명의 주소" }]);
    expect(h.fake.writesTo("customer_addr")).toEqual([]);
    expect(bookByContent("익명 거래")?.cust_id).toBe(1);
    expect(h.fake.tables.customer).toEqual([SHARED_ANON]);
  });

  it("서버의 공용 익명 주소 이력이 파일과 실제로 다르면 422 — 다른 건수를 알린다", async () => {
    const { bytes } = await selfBackup(withSharedAddress);
    h.fake.tables.customer_addr[0].addr = "그 뒤에 바뀐 주소";
    const before = snapshot();
    h.fake.ops.length = 0;

    const error = await expectBlockedUnchanged(await restore(bytes), before);

    expect(error.details.anonymousCustomersWithDetails).toEqual([{ cust_id: 1, addrRows: 1 }]);
    expect(error.message).toContain("이 서버의 공용 익명에는 없는");
  });

  it("이름이 '익명 '(끝 공백)인 기관 거래처는 공용 익명이 아니다 — 연락처·주소 이력째 그 기관 거래처로 복구된다", async () => {
    const { bytes, rows } = await selfBackup({
      customer: [
        SHARED_ANON,
        { cust_id: 8, cust_sec_cd: 63, name: "익명 ", reg_num: "9999", tel: "02-000-0000", org_id: 10 },
      ],
      customer_addr: [{ cust_id: 8, cust_seq: 1, addr: "기관 주소 이력" }],
      acc_book: [book(8, "기관 거래")],
    });
    expect(rows("SELECT NAME FROM CUSTOMER WHERE CUST_ID = 8")).toEqual([["익명 "]]);

    const res = await restore(bytes);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.warnings).toEqual([]);
    const restored = customerOf("기관 거래")!;
    expect(restored).toMatchObject({ name: "익명 ", tel: "02-000-0000", cust_sec_cd: 63, org_id: 10 });
    expect(h.fake.tables.customer_addr).toHaveLength(1);
    expect(h.fake.tables.customer_addr[0]).toMatchObject({
      cust_id: restored.cust_id, cust_seq: 1, addr: "기관 주소 이력",
    });
    // 공용 익명은 그대로 한 행이다.
    expect(h.fake.tables.customer.filter((r) => r.org_id === null)).toEqual([SHARED_ANON]);
    expect(json.summary.report.CUSTOMER).toEqual({ imported: 1, skipped: 0 });
  });

  it("이름이 '익명 '인 기관 거래처에 시도·구분만 있어도 공용 익명으로 다시 잇지 않는다", async () => {
    const { bytes } = await selfBackup({
      customer: [
        SHARED_ANON,
        { cust_id: 8, cust_sec_cd: 777, name: "익명 ", reg_num: "9999", sido: 11, org_id: 10 },
      ],
      customer_addr: [],
      acc_book: [book(8, "기관 거래")],
    });

    const res = await restore(bytes);
    expect(res.status).toBe(200);

    expect((await res.json()).warnings).toEqual([]);
    expect(customerOf("기관 거래")).toMatchObject({ name: "익명 ", org_id: 10, sido: 11, cust_sec_cd: 777 });
    expect(bookByContent("기관 거래")?.cust_id).not.toBe(1);
  });
});

describe("자료복구 — 조용히 넘기지 않는 실패(200 + 경고)", () => {
  it("다른 기관의 장부가 쓰는 기존 거래처는 지워지지 않는다 — 남는다는 것을 경고로 알린다", async () => {
    seedTarget(true, {
      organ: [organ(10, "우리기관"), organ(11, "남의기관")],
      acc_book: [
        { acc_book_id: 9, org_id: 10, cust_id: 8, content: "복구 전 거래", acc_amt: 100 },
        { acc_book_id: 60, org_id: 11, cust_id: 8, content: "남의 거래", acc_amt: 9 },
      ],
    });

    const res = await restore(makeDb(FILE_WITH_BACKUP_CODES));
    expect(res.status).toBe(200);
    const warnings = (await res.json()).warnings as string[];

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("기존 자료 중 지우지 못한 것이 있습니다: 거래처");
    // 파일의 자료는 그대로 들어가고, 다른 기관의 거래와 그 거래처는 바뀌지 않는다.
    expect(customerOf("백업 거래")?.name).toBe("백업 거래처");
    expect(customerOf("남의 거래")).toMatchObject({ cust_id: 8, name: "복구 전 거래처" });
    expect(bookByContent("복구 전 거래")).toBeUndefined();
  });


  it("거래처 등록이 실패하면 경고로 알린다 — '파일에서 찾지 못해'라고 하지 않는다", async () => {
    seedTarget(false);
    // 구분코드가 숫자가 아니라 사전 검사가 코드로 읽지 못하는 행 — DB 가 넣을 때 거부한다.
    const file = makeDb(`${ANON_DDL}
      INSERT INTO CUSTOMER VALUES (7, 'abc', '코드가 깨진 거래처', '900101', '');
    `);

    const res = await restore(file);
    expect(res.status).toBe(200);
    const json = await res.json();
    const warnings = json.warnings as string[];

    expect(json.summary.report.CUSTOMER).toMatchObject({ imported: 0, skipped: 1, error: expect.any(String) });
    expect(bookByContent("익명 거래처(번호 7)")?.cust_id).toBe(1);
    expect(warnings.some((w) => w.includes("등록하지 못한 거래처를 쓰던 거래 1건"))).toBe(true);
    expect(warnings.some((w) => w.includes("일부 자료가 들어가지 않았습니다: 거래처 1건"))).toBe(true);
    expect(warnings.some((w) => w.includes("찾지 못해"))).toBe(false);
  });
});
