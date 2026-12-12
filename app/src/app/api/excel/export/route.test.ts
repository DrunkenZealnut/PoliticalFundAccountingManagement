// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import ExcelJS from "exceljs";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/excel/export — 장부에 연결된 거래처 상세는 요청자가 볼 수 있는 범위만 싣는다.
 * 라우트가 만든 xlsx 를 실제로 열어 셀 내용을 확인한다.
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

const cust = (custId: number, orgId: number | null, tag: string) => ({
  cust_id: custId,
  org_id: orgId,
  name: `${tag}-이름`,
  reg_num: `${tag}-번호`,
  addr: `${tag}-주소`,
  job: `${tag}-직업`,
  tel: `${tag}-전화`,
});
const book = (id: number, custId: number) => ({
  acc_book_id: id,
  org_id: 10,
  incm_sec_cd: 2,
  acc_sec_cd: 2,
  item_sec_cd: 97,
  cust_id: custId,
  acc_date: `2026060${id}`,
  acc_sort_num: id,
  content: `지출 ${id}`,
  acc_amt: 1000 * id,
  rcp_yn: "N",
});

beforeEach(() => {
  h.user = { id: "u1" };
  h.fake.reset();
  h.fake.seed({
    // u1 은 기관 10·12 소속, 11 은 아님
    user_organ: [
      { user_id: "u1", org_id: 10 },
      { user_id: "u1", org_id: 12 },
    ],
    organ: [{ org_id: 10, org_name: "우리기관", org_sec_cd: 50, acct_name: "회계" }],
    codevalue: [{ cv_id: 97, cv_name: "기부금" }],
    customer: [
      cust(100, 10, "우리"),
      cust(200, 11, "남의"),
      cust(300, null, "미지정"),
      cust(400, 12, "소속기관"),
    ],
    acc_book: [book(1, 100), book(2, 200), book(3, 300), book(4, 400)],
  });
});

async function sheetText(qs: string) {
  const res = await GET(new NextRequest(`http://t/api/excel/export?${qs}`));
  expect(res.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  const cells: string[] = [];
  wb.eachSheet((ws) =>
    ws.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value ?? "")))),
  );
  return cells.join("\n");
}

describe("GET /api/excel/export — 거래처 상세 범위", () => {
  it("그 기관·기관 미지정·요청자 소속 기관의 거래처는 상세가 실린다", async () => {
    const text = await sheetText("orgId=10&type=expense");
    for (const tag of ["우리", "미지정", "소속기관"]) {
      expect(text).toContain(`${tag}-이름`);
      expect(text).toContain(`${tag}-주소`);
    }
  });

  it("요청자가 소속되지 않은 기관의 거래처는 장부에 연결돼 있어도 상세가 실리지 않는다", async () => {
    const text = await sheetText("orgId=10&type=expense");
    for (const field of ["이름", "번호", "주소", "직업", "전화"]) {
      expect(text).not.toContain(`남의-${field}`);
    }
    // 그 거래 행 자체는 빠지지 않는다(금액·내역은 그 기관 장부의 것)
    expect(text).toContain("지출 2");
  });

  it("요청자가 그 기관에도 소속되면 상세가 실린다", async () => {
    h.fake.tables.user_organ.push({ user_id: "u1", org_id: 11 });
    const text = await sheetText("orgId=10&type=expense");
    expect(text).toContain("남의-이름");
  });

  it("소속되지 않은 기관은 403", async () => {
    const res = await GET(new NextRequest("http://t/api/excel/export?orgId=11&type=expense"));
    expect(res.status).toBe(403);
  });
});
