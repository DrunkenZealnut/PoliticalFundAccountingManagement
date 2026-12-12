import { cookies } from "next/headers";
import { APP_SESSION_COOKIE, sessionSigningKeyFromEnv, verifySessionToken } from "./token";

/**
 * 서버(라우트 핸들러)에서 현재 요청의 앱 세션을 확인한다.
 *
 * 세션이 유효하면 고정 오너 id(`APP_OWNER_USER_ID`)를 돌려준다. 기관 소속(user_organ)은
 * 예전 Supabase Auth 사용자 id 로 묶여 있으므로, 그 id 를 그대로 오너 id 로 써서
 * 기존 소속 검증·기관 목록이 바뀌지 않게 한다.
 */
export async function getAppSessionUser(): Promise<{ id: string } | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(APP_SESSION_COOKIE)?.value;
  if (!(await verifySessionToken(token, sessionSigningKeyFromEnv()))) return null;
  const ownerId = process.env.APP_OWNER_USER_ID;
  if (!ownerId) {
    console.error("[app-auth] APP_OWNER_USER_ID 가 설정되지 않았습니다");
    return null;
  }
  return { id: ownerId };
}
