/** 브라우저용 앱 세션 헬퍼 (Supabase Auth 대체). */

export type AppUser = { id: string };

/** 현재 로그인한 오너. 로그인 안 됐으면 null. */
export async function fetchAppUser(): Promise<AppUser | null> {
  const res = await fetch("/api/app-auth/session", { cache: "no-store" });
  if (!res.ok) return null;
  const json = (await res.json()) as { user?: AppUser | null };
  return json.user ?? null;
}

/** 비밀번호로 로그인. 실패하면 사용자에게 보일 메시지를 담아 던진다. */
export async function appLogin(password: string): Promise<AppUser> {
  const res = await fetch("/api/app-auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const json = (await res.json().catch(() => ({}))) as { userId?: string; error?: string };
  if (!res.ok || !json.userId) throw new Error(json.error || "로그인에 실패했습니다.");
  return { id: json.userId };
}

export async function appLogout(): Promise<void> {
  await fetch("/api/app-auth/logout", { method: "POST" });
}
