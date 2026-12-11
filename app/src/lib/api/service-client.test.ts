import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * service_role 전용 클라이언트 — 서비스 키가 없을 때 anon 키로 대체하지 않는지 고정한다.
 */
const createClientMock = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => { from: (t: string) => string }>(() => ({
    from: (t: string) => `chain:${t}`,
  })),
);
vi.mock("@supabase/supabase-js", () => ({ createClient: createClientMock }));

import {
  createServiceClient,
  hasServiceRoleKey,
  serviceKeyMissingResponse,
  ServiceRoleKeyMissingError,
} from "./service-client";

const saved = { ...process.env };

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
  createClientMock.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

describe("createServiceClient", () => {
  it("서비스 키가 있으면 그 키로 pfam 스키마 클라이언트를 만든다(첫 사용 때 한 번)", () => {
    const client = createServiceClient();
    expect(createClientMock).not.toHaveBeenCalled(); // 지연 생성

    expect(client.from("acc_book")).toBe("chain:acc_book");
    client.from("customer");

    expect(createClientMock).toHaveBeenCalledTimes(1);
    expect(createClientMock).toHaveBeenCalledWith("http://localhost", "service-key", {
      db: { schema: "pfam" },
    });
  });

  it("서비스 키가 없으면 만들 때는 통과하고, 쓸 때 실패한다 — anon 키로 대체하지 않는다", () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const client = createServiceClient(); // 모듈 최상위 호출이 임포트를 깨지 않아야 한다
    expect(() => client.from("acc_book")).toThrow(ServiceRoleKeyMissingError);
    expect(createClientMock).not.toHaveBeenCalled(); // anon 키(설정돼 있음)로 클라이언트를 만들지 않는다
  });

  it("공백뿐인 키는 없는 것으로 본다", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "   ";
    expect(hasServiceRoleKey()).toBe(false);
    expect(() => createServiceClient().from("acc_book")).toThrow(ServiceRoleKeyMissingError);
  });
});

describe("serviceKeyMissingResponse", () => {
  it("키가 있으면 null", () => {
    expect(serviceKeyMissingResponse()).toBeNull();
  });
  it("키가 없으면 500", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const res = serviceKeyMissingResponse();
    expect(res?.status).toBe(500);
    expect((await res!.json()).error).toBeTruthy();
  });
});
