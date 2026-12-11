// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/system/export-sqlite (자료백업) — 취합기관(COL_ORGAN).
 *
 * 서버의 col_organ 은 PK 가 자동 채번 `id` 다(scripts/002). 공식 COL_ORGAN 에는 ID 칼럼이 없으므로
 * 이 칼럼이 파일로 따라가면 백업 전체가 실패한다. 취합기관이 있는 기관도 백업이 되고, 그 파일을
 * 복구(import-sqlite)한 뒤에도 다시 백업이 되는지 확인한다.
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

import { GET, stripAppOnlyColOrganColumns } from "./route";
import { POST as IMPORT } from "../import-sqlite/route";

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

beforeEach(() => {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    user_organ: [{ user_id: "u1", org_id: 10 }],
    codeset: [{ cs_id: 2, cs_name: "구분" }],
    codevalue: [
      { cv_id: 50, cs_id: 2, cv_name: "기관구분", cv_order: 1 },
      { cv_id: 63, cs_id: 2, cv_name: "거래처구분", cv_order: 2 },
    ],
    organ: [organ(10, "우리기관"), organ(11, "남의기관")],
    customer: [{ cust_id: 1, cust_sec_cd: 63, name: "익명", org_id: null }],
    col_organ: [
      { id: 7, org_id: 10, org_sec_cd: 50, org_name: "우리 취합 대상" },
      { id: 8, org_id: 11, org_sec_cd: 50, org_name: "남의 취합 대상" },
    ],
  });
});

async function exportBytes(qs = "orgId=10"): Promise<Uint8Array> {
  const res = await GET(new NextRequest(`http://t/api/system/export-sqlite?${qs}`));
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

function open(bytes: Uint8Array) {
  const db = new SQL.Database(bytes);
  return (sql: string) => db.exec(sql)[0]?.values ?? [];
}

function restore(bytes: Uint8Array) {
  const file = {
    name: "backup.db",
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
  const fields: Record<string, unknown> = { file, orgId: "10", conflictPolicy: "overwrite" };
  const request = { formData: async () => ({ get: (k: string) => fields[k] ?? null }) };
  return IMPORT(request as unknown as NextRequest);
}

describe("자료백업 — 취합기관(COL_ORGAN)", () => {
  it("취합기관이 있는 기관도 백업된다 — 서버 전용 id 칼럼은 파일에 넣지 않는다", async () => {
    const rows = open(await exportBytes());

    expect(rows("PRAGMA table_info(COL_ORGAN)").map((c) => c[1])).toEqual([
      "ORG_ID", "ORG_SEC_CD", "ORG_NAME",
    ]);
    // 그 기관의 취합기관만 실린다.
    expect(rows("SELECT ORG_SEC_CD, ORG_NAME FROM COL_ORGAN")).toEqual([[50, "우리 취합 대상"]]);
  });

  it("그 파일을 복구한 뒤에도 다시 백업된다 — 취합기관은 그대로고 다른 기관 행은 바뀌지 않는다", async () => {
    const first = await exportBytes();

    const res = await restore(first);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.summary.report.COL_ORGAN).toEqual({ imported: 1, skipped: 0 });

    const mine = h.fake.tables.col_organ.filter((r) => r.org_id === 10);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ org_sec_cd: 50, org_name: "우리 취합 대상" });
    expect(mine[0].id).toEqual(expect.any(Number)); // 서버가 새로 매긴 번호
    expect(h.fake.tables.col_organ).toContainEqual({
      id: 8, org_id: 11, org_sec_cd: 50, org_name: "남의 취합 대상",
    });

    const again = open(await exportBytes());
    expect(again("SELECT ORG_SEC_CD, ORG_NAME FROM COL_ORGAN")).toEqual([[50, "우리 취합 대상"]]);
  });
});

describe("stripAppOnlyColOrganColumns", () => {
  it("id 만 빼고 나머지는 그대로 둔다", () => {
    expect(stripAppOnlyColOrganColumns({ id: 7, org_id: 1, org_sec_cd: 50, org_name: "취합" })).toEqual({
      org_id: 1, org_sec_cd: 50, org_name: "취합",
    });
  });

  it("뺄 칼럼이 없으면 같은 객체를 돌려준다", () => {
    const row = { org_id: 1, org_sec_cd: 50, org_name: "취합" };
    expect(stripAppOnlyColOrganColumns(row)).toBe(row);
  });
});
