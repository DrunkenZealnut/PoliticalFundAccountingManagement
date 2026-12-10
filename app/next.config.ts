import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // exceljs → unzipper(0.12, 보안 override)의 미사용 선택 의존성 @aws-sdk/client-s3 를 빈 모듈로 대체
  turbopack: {
    resolveAlias: {
      "@aws-sdk/client-s3": "./src/lib/stubs/empty-module.js",
    },
  },
  // HWPX 생성 라우트가 fs로 읽는 템플릿을 서버리스 번들에 포함 (Vercel)
  outputFileTracingIncludes: {
    "/api/hwpx/generate": ["./public/hwpx-templates/**"],
    "/api/hwpx/income-ledger": ["./public/hwpx-templates/**"],
    "/api/hwpx/accounting-report": ["./public/hwpx-templates/**"],
    "/api/hwpx/reimbursement-claim": ["./public/hwpx-templates/**"],
    "/api/hwpx/reimbursement-doclist": ["./public/hwpx-templates/**"],
  },
};

export default nextConfig;
