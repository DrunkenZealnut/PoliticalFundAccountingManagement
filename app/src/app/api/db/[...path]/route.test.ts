import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({ user: { id: "owner" } as { id: string } | null }));
vi.mock("@/lib/app-auth/server", () => ({ getAppSessionUser: vi.fn(async () => h.user) }));

import { GET, POST } from "./route";

const fetchMock = vi.fn();
const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) });

describe("/api/db 프록시", () => {
  beforeEach(() => {
    h.user = { id: "owner" };
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sb.example");
    fetchMock.mockResolvedValue(new Response("[]", { status: 200, headers: { "content-type": "application/json", "content-range": "0-0/1" } }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("rest/v1 요청을 service 키·pfam 프로필로 전달한다", async () => {
    const req = new NextRequest("http://t/api/db/rest/v1/organ?select=*", {
      headers: { "accept-profile": "pfam", authorization: "Bearer app-session-proxy" },
    });
    const res = await GET(req, ctx(["rest", "v1", "organ"]));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-range")).toBe("0-0/1");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://sb.example/rest/v1/organ?select=*");
    const headers = init.headers as Headers;
    expect(headers.get("authorization")).toBe("Bearer service-key");
    expect(headers.get("apikey")).toBe("service-key");
    expect(headers.get("accept-profile")).toBe("pfam");
  });

  it("세션 없으면 401, 전달 안 함", async () => {
    h.user = null;
    const res = await GET(new NextRequest("http://t/api/db/rest/v1/organ"), ctx(["rest", "v1", "organ"]));
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rest/v1 밖 경로(auth 등)는 막는다", async () => {
    const res = await GET(new NextRequest("http://t/api/db/auth/v1/admin/users"), ctx(["auth", "v1", "admin", "users"]));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("허용 목록 밖 RPC·이상한 세그먼트는 막는다", async () => {
    const req = new NextRequest("http://t/api/db/rest/v1/rpc/delete_org_data", { method: "POST", body: "{}" });
    expect((await POST(req, ctx(["rest", "v1", "rpc", "delete_org_data"]))).status).toBe(403);
    const bad = new NextRequest("http://t/api/db/rest/v1/x");
    expect((await GET(bad, ctx(["rest", "v1", "..", "auth"]))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("pfam 외 스키마는 막는다", async () => {
    const req = new NextRequest("http://t/api/db/rest/v1/x", {
      method: "POST",
      headers: { "content-profile": "public" },
      body: "{}",
    });
    const res = await POST(req, ctx(["rest", "v1", "x"]));
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("프로필 헤더가 없어도 pfam 으로 고정한다", async () => {
    const req = new NextRequest("http://t/api/db/rest/v1/rpc/finalize_settlement", { method: "POST", body: "{}" });
    await POST(req, ctx(["rest", "v1", "rpc", "finalize_settlement"]));
    expect((fetchMock.mock.calls[0][1].headers as Headers).get("content-profile")).toBe("pfam");
  });
});
