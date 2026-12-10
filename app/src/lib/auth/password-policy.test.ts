import { describe, it, expect } from "vitest";
import {
  MIN_PASSWORD_LENGTH,
  isSignupEnabled,
  validateNewPassword,
} from "./password-policy";

describe("validateNewPassword", () => {
  it("최소 길이는 8자", () => {
    expect(MIN_PASSWORD_LENGTH).toBe(8);
  });
  it("7자 이하는 거부 (예전 최소 4자 비밀번호 포함)", () => {
    expect(validateNewPassword("abcd")).toMatch("8자");
    expect(validateNewPassword("abc1234")).toMatch("8자");
  });
  it("8자 이상은 허용", () => {
    expect(validateNewPassword("abcd1234")).toBeNull();
    expect(validateNewPassword("정치자금회계관리")).toBeNull();
  });
  it("72바이트 초과 거부 (bcrypt 절단 방지)", () => {
    expect(validateNewPassword("a1".repeat(37))).toMatch("72");
    // 한글은 3바이트 — 25자 = 75바이트
    expect(validateNewPassword("가나다".repeat(9))).toMatch("72");
  });
  it("같은 문자 반복 거부", () => {
    expect(validateNewPassword("aaaaaaaa")).toMatch("반복");
  });
});

describe("isSignupEnabled", () => {
  it("기본(미설정)은 가입 노출", () => {
    expect(isSignupEnabled(undefined)).toBe(true);
    expect(isSignupEnabled("false")).toBe(true);
  });
  it("NEXT_PUBLIC_SIGNUP_DISABLED=true 이면 숨김", () => {
    expect(isSignupEnabled("true")).toBe(false);
  });
});

describe("validateNewPassword 유니코드", () => {
  it("이모지는 코드포인트 단위로 센다 (4개 = 4자 → 거부)", () => {
    expect(validateNewPassword("🔒🔑🔒🔑")).toMatch("8자");
  });
  it("이모지 하나만 반복한 비밀번호 거부", () => {
    expect(validateNewPassword("🔒".repeat(8))).toMatch("반복");
  });
});
