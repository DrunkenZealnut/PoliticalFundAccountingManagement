import { describe, it, expect } from "vitest";
import { signSessionToken, verifySessionToken, timingSafeEqualString, sessionSigningKey, APP_SESSION_MAX_AGE } from "./token";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000;

describe("app-auth token", () => {
  it("서명한 토큰은 같은 비밀로 검증된다", async () => {
    const t = await signSessionToken(SECRET, NOW);
    expect(await verifySessionToken(t, SECRET, NOW + 10)).toBe(true);
  });

  it("다른 비밀·변조·만료·짧은 비밀은 거부한다", async () => {
    const t = await signSessionToken(SECRET, NOW);
    expect(await verifySessionToken(t, "o".repeat(40), NOW)).toBe(false);
    const [exp, sig] = t.split(".");
    expect(await verifySessionToken(`${Number(exp) + 999}.${sig}`, SECRET, NOW)).toBe(false);
    expect(await verifySessionToken(t, SECRET, NOW + APP_SESSION_MAX_AGE + 1)).toBe(false);
    expect(await verifySessionToken(t, "short", NOW)).toBe(false);
    expect(await verifySessionToken("", SECRET, NOW)).toBe(false);
    expect(await verifySessionToken("garbage", SECRET, NOW)).toBe(false);
  });

  it("서명 키는 비밀번호에 묶인다 — 비밀번호를 바꾸면 기존 세션이 끊긴다", async () => {
    const k1 = sessionSigningKey({ APP_SESSION_SECRET: SECRET, APP_PASSWORD: "first-password-1" })!;
    const k2 = sessionSigningKey({ APP_SESSION_SECRET: SECRET, APP_PASSWORD: "second-password-2" })!;
    const t = await signSessionToken(k1, NOW);
    expect(await verifySessionToken(t, k1, NOW)).toBe(true);
    expect(await verifySessionToken(t, k2, NOW)).toBe(false);
  });

  it("설정이 모자라면 서명 키가 없다", () => {
    expect(sessionSigningKey({ APP_SESSION_SECRET: SECRET, APP_PASSWORD: "short" })).toBeNull();
    expect(sessionSigningKey({ APP_SESSION_SECRET: "short", APP_PASSWORD: "long-enough-password" })).toBeNull();
    expect(sessionSigningKey({})).toBeNull();
  });

  it("문자열 비교", async () => {
    expect(await timingSafeEqualString("abc", "abc")).toBe(true);
    expect(await timingSafeEqualString("abc", "abcd")).toBe(false);
  });
});
