// unzipper 0.12(exceljs 하위, 보안 패치용 override)의 Open.s3_v3 가 함수 안에서
// require('@aws-sdk/client-s3') 하는 선택 의존성을 번들러가 정적 해석해 빌드가 실패한다.
// 앱은 S3 경로를 쓰지 않으므로 빈 모듈로 alias 한다(next.config.ts turbopack.resolveAlias).
module.exports = {};
