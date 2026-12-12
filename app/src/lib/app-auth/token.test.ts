import { describe, it, expect } from "vitest";
import { signSessionToken, verifySessionToken, timingSafeEqualString, APP_SESSION_MAX_AGE } from "./token";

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

  it("문자열 비교", async () => {
    expect(await timingSafeEqualString("abc", "abc")).toBe(true);
    expect(await timingSafeEqualString("abc", "abcd")).toBe(false);
  });
});
