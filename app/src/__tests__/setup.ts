import "@testing-library/jest-dom/vitest";

// API 라우트는 service_role 키가 없으면 500 으로 멈춘다(anon 대체 없음).
// 테스트는 가짜 키를 기본값으로 두고, "키 없음" 케이스는 각 테스트가 직접 지운다.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-service-role-key";
