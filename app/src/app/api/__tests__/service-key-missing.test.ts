// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * service_role 키가 없을 때 — 서비스 클라이언트를 쓰는 모든 핸들러가 예외를 던지지 않고
 * JSON 500 으로 답한다(anon 키로 대체하지도, DB 클라이언트를 만들지도 않는다).
 *
 * 소속을 역조회하는 핸들러(장부 수정·삭제, 거래처 수정·삭제·주소 이력, 일부 서식 생성)는 공통
 * 소속 가드보다 먼저 DB 를 읽는다. 그래서 가드에만 맡기지 않고 핸들러 첫머리에서 확인한다.
 */
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-must-not-be-used";
  return { createClient: null as unknown as ReturnType<typeof import("vitest").vi.fn> };
});

vi.mock("@supabase/supabase-js", () => {
  h.createClient = vi.fn(() => {
    throw new Error("서비스 키 없이 DB 클라이언트를 만들면 안 된다");
  });
  return { createClient: h.createClient };
});
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServer: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
  })),
}));

import * as accBook from "../acc-book/route";
import * as codes from "../codes/route";
import * as customers from "../customers/route";
import * as evidenceFile from "../evidence-file/route";
import * as excelExport from "../excel/export/route";
import * as hwpxAccountingReport from "../hwpx/accounting-report/route";
import * as hwpxGenerate from "../hwpx/generate/route";
import * as hwpxIncomeLedger from "../hwpx/income-ledger/route";
import * as hwpxReimbursementClaim from "../hwpx/reimbursement-claim/route";
import * as hwpxReimbursementDoclist from "../hwpx/reimbursement-doclist/route";
import * as organ from "../organ/route";
import * as reimbursementAggregate from "../reimbursement/claim-form/aggregate/route";
import * as exportSqlite from "../system/export-sqlite/route";
import * as importSqlite from "../system/import-sqlite/route";
import * as recomputeSettlement from "../system/recompute-settlement/route";
import * as workflowStatus from "../system/workflow-status/route";

type Handler = (request: NextRequest) => Promise<Response>;

const get = (path: string) => new NextRequest(`http://t${path}`);
const post = (path: string, body: unknown) =>
  new NextRequest(`http://t${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** [이름, 핸들러, 유효한 요청] — 키만 있으면 DB 조회까지 나아가는 요청이다. */
const CASES: Array<[string, Handler, () => NextRequest]> = [
  ["acc-book GET", accBook.GET, () => get("/api/acc-book?orgId=10")],
  ["acc-book POST insert", accBook.POST, () => post("/api/acc-book", { action: "insert", data: { org_id: 10 } })],
  ["acc-book POST update", accBook.POST, () => post("/api/acc-book", { action: "update", acc_book_id: 1, data: { content: "x" } })],
  ["acc-book POST delete", accBook.POST, () => post("/api/acc-book", { action: "delete", acc_book_id: 1 })],
  ["codes GET", codes.GET as unknown as Handler, () => get("/api/codes")],
  ["customers GET", customers.GET, () => get("/api/customers?orgId=10")],
  ["customers POST update", customers.POST, () => post("/api/customers", { action: "update", cust_id: 1, data: { name: "x" } })],
  ["customers POST delete", customers.POST, () => post("/api/customers", { action: "delete", cust_id: 1 })],
  ["customers POST save_addr_history", customers.POST, () => post("/api/customers", { action: "save_addr_history", cust_id: 1, data: {} })],
  ["evidence-file GET", evidenceFile.GET, () => get("/api/evidence-file?orgId=10&accBookId=1")],
  ["evidence-file POST", evidenceFile.POST, () => post("/api/evidence-file", { orgId: 10, fileName: "a.png", fileType: "image/png", fileData: "AA==" })],
  ["evidence-file DELETE", evidenceFile.DELETE, () => get("/api/evidence-file?orgId=10&fileId=1")],
  ["excel/export GET", excelExport.GET, () => get("/api/excel/export?orgId=10&type=income")],
  ["hwpx/accounting-report POST", hwpxAccountingReport.POST, () => post("/api/hwpx/accounting-report", { orgId: 10, formId: "22-1" })],
  ["hwpx/generate POST", hwpxGenerate.POST, () => post("/api/hwpx/generate", { orgId: 10, formId: "1", values: {} })],
  ["hwpx/income-ledger POST", hwpxIncomeLedger.POST, () => post("/api/hwpx/income-ledger", { orgId: 10 })],
  ["hwpx/reimbursement-claim POST", hwpxReimbursementClaim.POST, () => post("/api/hwpx/reimbursement-claim", { orgId: 10, values: {} })],
  ["hwpx/reimbursement-doclist POST", hwpxReimbursementDoclist.POST, () => post("/api/hwpx/reimbursement-doclist", { orgId: 10 })],
  ["organ POST", organ.POST, () => post("/api/organ", { action: "preview", orgId: 10 })],
  ["reimbursement aggregate POST", reimbursementAggregate.POST, () => post("/api/reimbursement/claim-form/aggregate", { orgId: 10 })],
  ["export-sqlite GET", exportSqlite.GET, () => get("/api/system/export-sqlite?orgId=10")],
  ["import-sqlite POST", importSqlite.POST, () => post("/api/system/import-sqlite", {})],
  ["recompute-settlement POST", recomputeSettlement.POST, () => post("/api/system/recompute-settlement", { orgId: 10 })],
  ["workflow-status GET", workflowStatus.GET, () => get("/api/system/workflow-status?orgId=10")],
];

describe("service_role 키가 없으면 모든 핸들러가 JSON 500 으로 답한다", () => {
  let savedKey: string | undefined;

  beforeEach(() => {
    savedKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    h.createClient.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = savedKey;
    vi.restoreAllMocks();
  });

  it.each(CASES)("%s", async (_name, handler, makeRequest) => {
    const res = await handler(makeRequest());

    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ error: "서버 설정 오류입니다" });
    expect(h.createClient).not.toHaveBeenCalled();
  });

  it("서비스 클라이언트를 쓰는 라우트가 이 목록에서 빠지지 않았다", async () => {
    const { readdirSync, readFileSync, statSync } = await import("fs");
    const { join, relative } = await import("path");
    const apiDir = join(process.cwd(), "src", "app", "api");
    const routes: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (name === "route.ts") routes.push(full);
      }
    };
    walk(apiDir);

    for (const file of routes) {
      const src = readFileSync(file, "utf-8");
      if (!src.includes("createServiceClient(")) continue;
      const handlers = src.match(/^export async function (GET|POST|DELETE|PUT|PATCH)\b/gm) ?? [];
      const guards = src.match(/serviceKeyMissingResponse\(\)/g) ?? [];
      expect(
        guards.length,
        `${relative(apiDir, file)}: 핸들러 ${handlers.length}개 중 키 확인이 ${guards.length}개`,
      ).toBeGreaterThanOrEqual(handlers.length);
    }
  });
});
