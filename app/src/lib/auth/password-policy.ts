/**
 * 신규 비밀번호 정책 (가입 시 클라이언트 검증 SSOT).
 *
 * - 최소 8자: NIST SP 800-63B 의 사용자 지정 비밀번호 최소 길이.
 * - 최대 72자: Supabase Auth(bcrypt)가 72바이트까지만 쓰므로 초과분이 조용히 무시되는 것을 막는다.
 *
 * 로그인에는 적용하지 않는다 — 정책 강화 이전(최소 4자)에 가입한 기존 사용자가
 * 그대로 로그인할 수 있어야 한다. 서버측 강제는 Supabase 대시보드
 * (Authentication → Providers → Email → Minimum password length)에서 같은 값으로 맞춘다.
 */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 72;

/** 신규 비밀번호가 정책을 만족하면 null, 아니면 사용자에게 보여줄 오류 메시지. */
export function validateNewPassword(password: string): string | null {
  // 코드포인트 단위(이모지 등 서로게이트 쌍을 한 글자로)로 센다.
  if ([...password].length < MIN_PASSWORD_LENGTH) {
    return `비밀번호는 최소 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`;
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_LENGTH) {
    return `비밀번호가 너무 깁니다(최대 ${MAX_PASSWORD_LENGTH}바이트).`;
  }
  if (/^(.)\1*$/u.test(password)) {
    return "같은 문자만 반복한 비밀번호는 사용할 수 없습니다.";
  }
  return null;
}

/**
 * 공개 회원가입 노출 여부. 기본은 열림(현재 동작 유지).
 * Supabase 대시보드에서 가입을 끈 경우 NEXT_PUBLIC_SIGNUP_DISABLED=true 로
 * 로그인 화면의 회원가입 토글도 숨긴다(UI만 — 실제 차단은 Supabase 설정이 담당).
 * 순수 함수 — 호출부가 `process.env.NEXT_PUBLIC_SIGNUP_DISABLED`를 넘긴다(Next 빌드 인라인).
 */
export function isSignupEnabled(signupDisabledFlag: string | undefined): boolean {
  return signupDisabledFlag !== "true";
}
