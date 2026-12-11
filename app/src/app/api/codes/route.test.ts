import { describe, it, expect, beforeEach, vi } from "vitest";
import type { FakeSupabase } from "@/__tests__/fake-supabase";

/**
 * /api/codes — service_role 키가 없으면 anon 으로 대체하지 않고 500 으로 멈춘다.
 */
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  return { fake: null as unknown as FakeSupabase, createClient: null as unknown as ReturnType<typeof vi.fn> };
});

vi.mock("@supabase/supabase-js", async () => {
  const { createFakeSupabase } = await import("@/__tests__/fake-supabase");
  h.fake = createFakeSupabase();
  h.createClient = vi.fn(() => h.fake.client);
  return { createClient: h.createClient };
});

beforeEach(() => {
  vi.resetModules(); // 라우트의 모듈 캐시(코드표 1시간 캐시)를 테스트마다 비운다
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
});

describe("GET /api/codes", () => {
  it("키가 없으면 500 — anon 키가 있어도 클라이언트를 만들지 않는다", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("./route");

    const res = await GET();
    expect(res.status).toBe(500);
    expect(h.createClient).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("키가 있으면 코드표를 돌려준다", async () => {
    const { GET } = await import("./route");
    h.fake.reset();
    h.fake.seed({
      codevalue: [{ cv_id: 82, cs_id: 10, cv_name: "보조금", cv_order: 1 }],
      acc_rel: [{ acc_rel_id: 1, input_yn: "Y", acc_order: 1 }],
    });

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.codeValues).toHaveLength(1);
    expect(json.accRels).toHaveLength(1);
  });
});
