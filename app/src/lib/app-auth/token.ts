/**
 * 앱 단일 비밀번호 잠금 — 세션 토큰 서명/검증 (Web Crypto, 미들웨어·라우트 공용).
 *
 * 이 앱은 오너 혼자 쓴다. Supabase Auth 대신 환경변수 비밀번호(APP_PASSWORD)로 로그인하고,
 * 성공하면 `APP_SESSION_SECRET` 으로 HMAC-SHA256 서명한 토큰을 httpOnly 쿠키로 준다.
 * 토큰 형식: `<만료 epoch초>.<base64url 서명>`.
 */

export const APP_SESSION_COOKIE = "pfam_session";
/** 세션 유지 기간(초) — 30일. */
export const APP_SESSION_MAX_AGE = 60 * 60 * 24 * 30;
/** 서명 비밀의 최소 길이 — 짧은 비밀은 설정 오류로 보고 세션을 만들지도 믿지도 않는다. */
export const MIN_SESSION_SECRET_LENGTH = 32;

const encoder = new TextEncoder();

function toBase64Url(bytes: ArrayBuffer): string {
  let bin = "";
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return toBase64Url(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

/** 길이가 달라도 시간이 새지 않게 비교한다(양쪽을 SHA-256 으로 고정 길이화). */
export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

/** APP_PASSWORD 최소 길이 — 공개 URL 에서 대입 시도를 버틸 만큼. */
export const MIN_APP_PASSWORD_LENGTH = 12;

export function isUsableSecret(secret: string | undefined): secret is string {
  return typeof secret === "string" && secret.length >= MIN_SESSION_SECRET_LENGTH;
}

/**
 * 서명 키 = 세션 비밀 + 앱 비밀번호. 비밀번호를 바꾸면 기존 세션이 모두 끊긴다
 * (쿠키가 새어도 비밀번호 교체로 무효화 가능). 설정이 모자라면 null.
 */
export function sessionSigningKey(env: {
  APP_SESSION_SECRET?: string;
  APP_PASSWORD?: string;
}): string | null {
  const secret = env.APP_SESSION_SECRET;
  const password = env.APP_PASSWORD ?? "";
  if (!isUsableSecret(secret) || password.length < MIN_APP_PASSWORD_LENGTH) return null;
  return `${secret}\u0000${password}`;
}

/** 현재 환경변수로 만든 서명 키(미들웨어·라우트 공용). */
export function sessionSigningKeyFromEnv(): string | null {
  return sessionSigningKey({
    APP_SESSION_SECRET: process.env.APP_SESSION_SECRET,
    APP_PASSWORD: process.env.APP_PASSWORD,
  });
}

export async function signSessionToken(secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const exp = String(nowSec + APP_SESSION_MAX_AGE);
  return `${exp}.${await hmac(secret, exp)}`;
}

export async function verifySessionToken(
  token: string | undefined | null,
  secret: string | null | undefined,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  if (!token || !secret || !isUsableSecret(secret)) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const exp = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(exp) || Number(exp) <= nowSec) return false;
  return timingSafeEqualString(sig, await hmac(secret, exp));
}
