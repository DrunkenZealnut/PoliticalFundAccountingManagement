import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * /api/address/search — 로그인 사용자만 외부 우편번호 API 를 호출한다.
 */
const state: { user: { id: string } | null } = { user: { id: "u1" } };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServer: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
  })),
}));

import { GET } from "./route";

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<NewAddressListResponse>
  <cmmMsgHeader><successYN>Y</successYN><totalCount>1</totalCount></cmmMsgHeader>
  <newAddressListAreaCd><zipNo>04524</zipNo><lnmAdres>서울 중구 세종대로 110</lnmAdres><rnAdres>서울 중구 태평로1가 31</rnAdres></newAddressListAreaCd>
</NewAddressListResponse>`;

const fetchMock = vi.fn(async () => ({ text: async () => XML }));

beforeEach(() => {
  state.user = { id: "u1" };
  process.env.EPOST_API_KEY = "test-epost-key";
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.EPOST_API_KEY;
});

const get = (qs: string) => GET(new NextRequest(`http://t/api/address/search?${qs}`));

describe("GET /api/address/search", () => {
  it("비로그인은 401 이고 외부 API 를 호출하지 않는다", async () => {
    state.user = null;
    const res = await get("keyword=세종대로");
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("로그인 상태에서는 검색된다", async () => {
    const res = await get("keyword=세종대로");
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.totalCount).toBe(1);
    expect(json.addresses).toHaveLength(1);
    expect(json.addresses[0].lnmAdres).toBe("서울 중구 세종대로 110");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("검색어가 짧으면 400", async () => {
    expect((await get("keyword=a")).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
