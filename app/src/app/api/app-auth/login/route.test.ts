import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";
import { APP_SESSION_COOKIE, sessionSigningKey, verifySessionToken } from "@/lib/app-auth/token";

const SECRET = "k".repeat(40);
const post = (body: unknown) =>
  POST(new NextRequest("http://t/api/app-auth/login", { method: "POST", body: JSON.stringify(body) }));

function setEnv() {
  vi.stubEnv("APP_PASSWORD", "correct-horse");
  vi.stubEnv("APP_SESSION_SECRET", SECRET);
  vi.stubEnv("APP_OWNER_USER_ID", "owner-uuid");
}

describe("POST /api/app-auth/login", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("맞는 비밀번호면 httpOnly 서명 쿠키와 오너 id 를 준다", async () => {
    setEnv();
    const res = await post({ password: "correct-horse" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ userId: "owner-uuid" });
    const cookie = res.cookies.get(APP_SESSION_COOKIE)!;
    expect(cookie.httpOnly).toBe(true);
    expect(await verifySessionToken(cookie.value, sessionSigningKey({ APP_SESSION_SECRET: SECRET, APP_PASSWORD: "correct-horse" }))).toBe(true);
  });

  it("틀린 비밀번호는 401, 쿠키 없음", async () => {
    setEnv();
    const res = await post({ password: "wrong" });
    expect(res.status).toBe(401);
    expect(res.cookies.get(APP_SESSION_COOKIE)).toBeUndefined();
  });

  it("설정이 빠지면 500 (빈 비밀번호로 열리지 않음)", async () => {
    vi.stubEnv("APP_PASSWORD", "");
    vi.stubEnv("APP_SESSION_SECRET", SECRET);
    vi.stubEnv("APP_OWNER_USER_ID", "owner-uuid");
    expect((await post({ password: "" })).status).toBe(500);
    setEnv();
    vi.stubEnv("APP_SESSION_SECRET", "short");
    expect((await post({ password: "correct-horse" })).status).toBe(500);
    setEnv();
    vi.stubEnv("APP_PASSWORD", "short-pw");
    expect((await post({ password: "short-pw" })).status).toBe(500);
  });
});
