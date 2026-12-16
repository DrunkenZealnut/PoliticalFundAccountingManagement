# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

정치자금 회계관리 시스템 — a political fund accounting management web app for Korean election campaigns. Manages income/expense ledgers, customer records, donation limits, Excel/SQLite I/O, and provides a static FAQ browser based on official election commission materials.

## Commands

All commands run from the `app/` directory.

> **CRITICAL — `node_modules/.bin` is empty in this environment.** Both `npm run *`
> and `npx <tool>` fail with `command not found` (vitest/eslint/next are not on PATH).
> Invoke the binaries via their node entry points directly:

```bash
cd app
node node_modules/next/dist/bin/next dev --port 3001        # Dev server (port 3001)
node node_modules/next/dist/bin/next build                  # Production build
node node_modules/eslint/bin/eslint.js <paths>              # Lint (v9 flat config)
node node_modules/vitest/vitest.mjs run                     # Run all tests
node node_modules/vitest/vitest.mjs run src/stores/auth.test.ts   # Single test file
```

(The `package.json` scripts — `npm run dev|build|lint|test|test:watch` — encode the
intended commands but only work where `.bin` is populated.)

## Architecture

### Tech Stack
- **Framework**: Next.js 16 (App Router) + React 19 + TypeScript 5
- **Database**: Supabase PostgreSQL with custom `pfam` schema and RLS
- **State**: Zustand (auth store persisted to localStorage)
- **UI**: shadcn/ui + Tailwind CSS v4 + Recharts
- **Data I/O**: ExcelJS (xlsx), sql.js (SQLite WASM)
- **Testing**: Vitest + React Testing Library (happy-dom)

### Next.js 16 Warning
This uses Next.js 16 which has breaking changes from training data. Always read `node_modules/next/dist/docs/` before writing Next.js-specific code. See `app/AGENTS.md`.

### DB Schema Gotcha
- `acc_ins_type` column is `VARCHAR(5)` (was CHAR(2), widened via `scripts/008`). PAY_METHODS codes are 3 chars ("118", "583").
- All dates stored as `YYYYMMDD` strings (not DATE type). UI uses `YYYY-MM-DD`, convert on save/display. **시분초(거래 시각 `acc_time`)는 쓰지 않는다** — `acc-time-input`(v0.7.0.0)으로 추가됐다가 `acc-time-removal`(v0.20.0.0)로 전면 제거했고 `scripts/019_drop_acc_time.sql`이 컬럼을 DROP한다. **명시적 Supabase select에 `acc_time`을 넣지 말 것**(컬럼 부재 → `column acc_book.acc_time does not exist`로 조회 실패; export의 `SELECT *`는 strip이 방어). **거래(장부/목록) 정렬 SSOT는 `lib/accounting/acc-book-sort.ts`의 `compareAccDateTime`(`acc_date`만)**, 같은 날 tie-break는 호출부가 `incm_sec_cd`(수입 우선 — 잔액 음수 방지) → `acc_book_id`로 잇는다. export는 `fillExportSortNumbers`가 `acc_date → 수입먼저 → acc_book_id`로 `acc_sort_num`을 재부여(Supabase 정렬은 `.order("acc_date").order("acc_sort_num",{nullsFirst:true}).order("acc_book_id")`). 영수증 채번(`receipt-no.ts`)·첨부서류 목록은 정렬 SSOT에서 의도적 제외.
- `customer.org_id` (added via `scripts/011`) scopes counterparties per organization — a same-name counterparty in two orgs is two rows. The anonymous customer (`name='익명'`) is shared with `org_id` NULL. Every customer read/write/match path must filter/set `org_id` (customers API, customer + customer-batch pages, acc-book batch matching, import/export-sqlite). **Anonymous `cust_id` gotcha**: clients send the PFund2-compat sentinel `cust_id=-999` for "no counterparty", but Supabase `customer` has no `-999` row (import-sqlite remaps cust_id), so inserting it raises `acc_book_cust_id_fkey`. `api/acc-book/anonymous-customer.ts` (`needsAnonymousResolve`/`resolveAnonymousCustId`) resolves `-999/0/null` to the shared 익명 정본's real cust_id server-side on insert/update/batch_insert. (Read-side `org-metrics.ts` still compares against `-999` — a dead condition tracked in TODOS.)
- **연도(선거주기) 분리 가드 (`year-data-separation`, v0.27.0.0)**: 거래일↔org 회계기간 검증 SSOT는 `lib/accounting/acc-period.ts`(`isAccDateInOrgPeriod` — `[pre_acc_from(이월) || acc_from] ~ acc_to`, YYYYMMDD 사전식). `api/acc-book`(insert/update/batch_insert)가 기간 밖이면 `OUT_OF_PERIOD`(400), `_allowOutOfPeriod`(단건)/`allowOutOfPeriod`(배치) override 시 통과. 클라는 `lib/acc-book-client.ts`의 `postAccBook`(OUT_OF_PERIOD·SETTLED_PERIOD→confirm→재요청, 최대 2회 순차) 경유(income·**expense**·document-register·batch-import). **지출(expense)의 acc_book insert/update 는 `postAccBook`(API) 경유로 통일됨**(program-wide-review BX1 — 서버가 익명 resolve·기간검증·소속검증 일괄 처리, 과거의 클라측 인라인 `isAccDateInOrgPeriod` 가드 제거). **단 expense 삭제(단건·일괄)는 아직 supabase 브라우저 클라 직접**이라 API 서버 가드가 안 닿는다(옛 주기 잠금은 클라 인라인 가드로 income·expense 삭제 핸들러에 별도 적용). org당 선거주기는 `acc_from` 연도(= `election_cycle`, `scripts/021`). 혼입 점검: `app/scripts/scan-year-contamination.mjs`(exit≠0=혼입). **UI 분리(`year-separation-p2`, v0.28.0.0)**: 주기 판정 SSOT가 `acc-period.ts`에 `currentCycleOf`(사용자 기관 중 최신=현 주기)·`isOldCycle`(orgCycle<currentCycle, 보수적 false)로 확장. 옛 주기 org는 `hooks/use-org-cycle-lock.ts`(`useOrgCycleLock` — 자기완결형, 사용자 전체 기관 acc_from 조회 후 현 org가 옛 주기면 `locked`, 잠금해제는 org 단위 기억) + `components/dashboard/OrgCycleLockBanner.tsx`로 입력 4페이지(income·expense·document-register·batch-import) 저장 핸들러 가드 + 배너(읽기전용), `dashboard/layout` 사이드바 자물쇠 표식, `select-organ` 주기 배지·현 주기 필터를 건다. 잠금은 **UX 가드**일 뿐 데이터 무결성 1차 방어는 위 P1 서버검증이 계속 담당. **FR-07(산출물 주기 외 거래 경고)**: SSOT `acc-period.ts countOutOfPeriodRows`로 export-sqlite(응답 헤더 `X-Out-Of-Period`)·backup 페이지 alert·결산 handleSettle alert에 회계기간 밖 거래 경고 적용(차단 아님, 은폐 금지). reports·HWPX 서식은 후속.
- Migrations live in `app/scripts/0NN_*.sql` and are applied **manually via the Supabase SQL editor** (DDL cannot run through the service-role REST client). Latest is `025` (`012` = `delete_org_data` RPC, `013` = `finalize_settlement` RPC — **`023`으로 본문 갱신됨**, `014` = `acc_book`/`acc_book_bak`에 `acc_time CHAR(4)` 컬럼 추가 — **`019`로 폐기됨, 적용 금지**; `015` = `acc_book`에 `claim_amt` 컬럼 추가 — 보전 최종청구액; `016`/`017` = 과목 배분 추적 컬럼·영구화; `019` = `acc_book`/`acc_book_bak`에서 `acc_time` 컬럼 DROP — 시분초 미사용(`acc-time-removal`); `020` = `opinion` 복수 감사자 컬럼; `021` = `organ.election_cycle` 추가 — 선거주기(연도) 분리(`year-data-separation`), `acc_from` 연도로 백필, additive; `022` = `customer`/`customer_addr` org별 RLS 격리 — 006의 `auth.uid() IS NOT NULL`을 `org_id IN (user_organ...)`로 좁힘(익명 org_id NULL은 공용 유지, customer_addr는 cust_id 조인). **브라우저 직접쿼리 방어선일 뿐 — API는 service_role로 RLS 우회하므로 API 계층 IDOR는 organ 라우트식 user_organ 소속검증을 별도 적용해야 닫힘**; `023` = `opinion.settled_at` 추가(결산확정 플래그) + `finalize_settlement` RPC 갱신 — **organ.acc_from/acc_to 덮어쓰기 제거**(BX8, 회계기간·주기 판정 SSOT 오염 방지)·결산기간은 opinion 에만 저장, 확정 시각 기록. **opinion 컬럼 추가라 export-sqlite `APP_ONLY_OPINION_COLUMNS`에 `settled_at` 등록 필수**[반영됨]; `024` = `customer` 공유 익명(`org_id IS NULL AND name='익명'`) 부분 유니크 인덱스 — 재중복 차단(B3, **중복 제거 후 적용**, `cleanup-anon-customers.mjs`); `025` = `org_income_expense_totals(p_org_id)` RPC — acc-book GET 요약합계 SUM GROUP BY(P-3, **코드에 전건 폴백 있어 미적용도 안전**)). When adding migrations that touch `acc_book`/`acc_book_bak`, audit the export-sqlite route (see SQLite gotchas below — app-only columns must be stripped).

### Source Layout (`app/src/`)

```
app/api/          → route groups: codes, customers, acc-book, organ, excel/export, system/{export-sqlite,import-sqlite,recompute-settlement,workflow-status}, address/search, evidence-file, reimbursement/claim-form/aggregate, hwpx/{generate,income-ledger,accounting-report,reimbursement-claim,reimbursement-doclist}
app/dashboard/    → 28 pages: income, expense, document-register (manual entry), income-expense-book (재조정 수입·지출부 뷰어), income-expense-report, reports, submit, reset, backup (SQLite backup/restore), customer, customer-batch, organ, aggregate, audit, forms, settlement, estate, codes, submission-forms (선관위 제출서류 HWPX 생성), submission-wizard (제출 산출물 마법사 — 준비상태 점검·미리보기·zip 일괄생성, submission-forms/reports/reimbursement 오케스트레이션), etc. Several are org-type-gated (party-summary, supporter-summary, support-detail, donors) — see Org-Type Differentiation below.
app/login/        → 앱 비밀번호 잠금 화면 (APP_PASSWORD)
components/chat/  → ChatBubble (static FAQ browser, well-tested)
components/ui/    → shadcn/ui primitives (Button, Card, Dialog, Table, etc.)
components/wizard/ → 제출 마법사 4스텝(TrackSelectStep, ReadinessStep, PreviewStep, GenerateStep) — 판정·수치는 lib/accounting/submission-readiness·lib/submission 순수 함수를 그대로 표시만
hooks/            → use-code-values, use-donation-limit, use-sort, use-undo, use-hwpx-prefill, use-org-cycle-lock (옛 선거주기 org 읽기전용 잠금 — year-separation-p2)
lib/supabase/     → client.ts (browser → /api/db 프록시)
lib/app-auth/     → token (서명 쿠키), server (getAppSessionUser), client (로그인/로그아웃 fetch)
lib/chat/         → faq-data.ts (static FAQ items only)
lib/accounting/   → Business logic: settlement-calc (balances), funding-source, submission-forms, submission-readiness (제출 마법사 신호등 판정 — 기존 SSOT 조합만, 신규 계산 0), + PFund2 SQLite compat (organ-pair, pfund2-constants, parity-errors, import-helpers)
lib/expense-types.ts → Shared 3-level expense type data (선거비용/선거비용외) + PAY_METHODS
lib/wizard-mappings.ts → Wizard card definitions + code auto-mapping
lib/excel-template/ → Excel 산출물 빌더(ExcelJS 직접): burden-cost-form(부담비용), reimbursement-claim-form(보전청구서), income-expense-book(수입·지출부 13컬럼), report-combos(reports 페이지 계정×과목 조합), build-report-workbook(reports 배치 Excel 워크북 빌더 — reports/page.tsx와 submission-wizard GenerateStep이 공유). (구 선관위 템플릿 기반 경로 `/api/excel/report`+data-query/mappings/index 등은 v0.18.0.0에서 데드코드로 제거)
lib/submission/   → 제출 마법사 오케스트레이션 헬퍼(순수): wizard-forms(orgType별 트랙 서식 집합), generate-form(HWPX 생성 payload·엔드포인트 매핑 — FormInputPanel과 공유)
lib/hwpx/         → 선관위 제출서류 HWPX 생성: generate (토큰 치환 코어 + repackageSection 재패키징 헬퍼, JSZip·STORED mimetype), escape (XML escape + 날짜 포맷), form-fields (서식 정의 + 토큰 레지스트리 + dataFill 플래그, 템플릿은 public/hwpx-templates/*.hwpx). **회계장부 데이터 채움**(서식 7): income-ledger-builder (수입행→계정·과목 그룹·누계·잔액, 순수) + owpml-table (form-7-fill.hwpx 의 GROUP/ROW 마커 기반 표·행 동적 복제, 순수) → api/hwpx/income-ledger. 표는 문단(`<hp:p><hp:run>`) 안에 내장되므로 마커 경계·태그 균형 주의(특히 텍스트 셀 토큰화 시 `</hp:run>` 이중 닫힘). **회계보고서 데이터 채움**(서식 22-1·22-2·22-3·22-4, dataFill="accounting-report") → api/hwpx/accounting-report (formId 분기): 22-1 수입·지출보고서=report-summary-builder (자금원 구분별 수입/지출[선거비용·선거비용외] 집계, 순수) + 고정 셀 generateHwpx 치환(행 복제 없음); 22-2 선거비용 지출내역 집계표=election-expense-summary-builder (지출 중 선거비용만 자금원 4분류[후보자자산·후원회기부금·보조금·보조금외] 집계, 순수) + 고정 셀 generateHwpx 치환(15토큰: 합계/사무소/연락소계 × 5열). 22-1과 funding-source·classifyExpenseCategory SSOT 공유로 22-1 선거비용 합계 == 22-2 합계 보장(교차검증 테스트), 22-2엔 기타 열이 없어 미분류 자금원 선거비용은 보조금외에 흡수; 옵션 A(사무소 단일 집계)로 total=office·branch=0, 개별 연락소행은 수기용 빈 양식; 22-4 수입·지출부=income-ledger-builder 재사용(비고 컬럼 1열 추가 → form-7=13/22-4=14컬럼) + renderIncomeLedgerSection; 22-3 재산명세서=estate-builder (estate→구분 그룹/소계/합계, 순수; ESTATE_TYPES SSOT는 lib/accounting/estate-types) + owpml-table.renderEstateSection (단일 표 내 명세행 복제·c0[구분명] rowSpan 동적·2번째+행 c0 제거·표 전체 rowAddr 재계산). 템플릿 제작 스크립트는 app/scripts/make-form-*-fill.py. 새 dataFill 서식 추가 시 next.config outputFileTracingIncludes 와 form-fields.test 의 dataFill 예외 처리 확인.
stores/           → auth.ts (user + org state), help-mode.ts
types/database.ts → Supabase-generated types for pfam schema
```

### Database Schema (`pfam`)

Key tables: `organ` (organizations), `customer` (counterparties), `acc_book` (accounting ledger), `codeset`/`codevalue` (reference codes), `acc_rel` (code-org mapping), `estate` (assets), `opinion` (audit). RPC functions: `calculate_balance`, `export_org_data`, `delete_org_data` (atomic org cascade-delete, see below), `finalize_settlement` (`scripts/013`+`023`, 결산요약을 opinion 에 원자 저장 + `settled_at` 확정 플래그 기록; `023`에서 organ 회계기간 갱신 제거 — EXECUTE granted to `authenticated` only).

Organization types: party, lawmaker, candidate, supporter — determined by `orgSecCd` code.

### Org-Type Differentiation

The dashboard adapts to the selected org's `orgType`. `components/dashboard/QuickActions.tsx` defines `COMMON_ACTIONS` plus per-orgType `ORG_SPECIFIC_ACTIONS`; sidebar nav and some pages are org-type-specific (`party-summary`, `supporter-summary`, `support-detail`, `donors`). When adding an org-specific quick action, the `href` **must** match an existing `app/dashboard/<route>/page.tsx` — mismatches 404 (regression-guarded by `QuickActions.test.tsx`).

**FK cascade gotcha**: Most `org_id` foreign keys have **no `ON DELETE CASCADE`** (exceptions: `evidence_file.acc_book_id → acc_book`, `user_organ.user_id → auth.users`). Deleting an org therefore goes through the `delete_org_data(p_org_id)` RPC (`scripts/012`), which removes child rows in reverse-FK order inside one transaction. `customer.org_id` is nullable (added in `scripts/011` for org isolation) — shared/anonymous customers (`org_id IS NULL`) are preserved on delete. Evidence Storage files are removed by the API *before* the RPC (Postgres can't delete Storage objects).

### API Pattern

Server-side API routes use `SUPABASE_SERVICE_ROLE_KEY` to bypass RLS. Create the client with `createServiceClient()` (`lib/api/service-client.ts`) — **no anon-key fallback**: 키가 없으면 요청이 500으로 멈춘다(`requireOrgMembership`·`serviceKeyMissingResponse`). 클라이언트는 첫 사용 때 만들어지므로(지연 생성) 모듈 최상위에서 불러도 빌드·임포트가 깨지지 않는다.
```typescript
const supabase = createServiceClient(); // pfam 스키마, service_role 전용
```
service_role 은 RLS 를 우회하므로 **기관 범위는 라우트가 직접 좁힌다**: 요청 org 는 `requireOrgMembership` 로 확인하고, 수정·삭제는 본문의 `org_id` 가 아니라 **기존 행의 org** 로 판정한 뒤 쿼리에 `.eq("org_id", 검증된 org)` 를 건다(본문의 `org_id` 는 버린다). 거래처는 `lib/api/customer-scope.ts` 규칙을 따른다 — 장부에 연결(쓰기)은 그 기관 거래처·공용 익명·그 기관 장부가 이미 참조하는 거래처만, 장부를 따라 상세를 읽을 때는 그 기관·기관 미지정·요청자 소속 기관의 거래처만. 기관 자료를 다루지 않는 라우트도 로그인은 확인한다(`requireUser`, 예: `address/search`). **서비스 클라이언트를 쓰는 핸들러는 첫머리에서 `serviceKeyMissingResponse()` 를 확인한다** — 소속을 역조회하는 핸들러는 `requireOrgMembership` 보다 먼저 DB 를 읽으므로 가드에만 맡기면 키가 없을 때 JSON 500 대신 예외가 난다(전 라우트 회귀: `api/__tests__/service-key-missing.test.ts`). 라우트 테스트는 인메모리 대역 `src/__tests__/fake-supabase.ts` 로 "어느 기관 행이 바뀌었는가"를 상태로 검증한다. 이 대역은 `PFAM_SCHEMA`(마이그레이션의 PK·유니크·FK)를 강제하고 제약과 맞지 않는 `onConflict` 를 거부한다 — **테이블 제약이 바뀌면 `PFAM_SCHEMA` 도 같이 고칠 것**(대역이 느슨하면 테스트는 녹색인데 운영 DB 에서 실패한다).

POST routes use **action-based dispatch** — a single route handles multiple operations:
```typescript
// POST /api/acc-book
{ action: "insert" | "update" | "delete" | "backup" | "batch_receipt" | "batch_insert", ...payload }
```
For batch operations, internal metadata fields are prefixed with `_` (e.g., `_provider`, `_addr`) — the API processes them (customer matching/creation) then strips all `_`-prefixed keys before DB insert.

### Code Values System

The `useCodeValues()` hook (via `useSyncExternalStore`) provides code lookups fetched once from `/api/codes`:
- `getName(cvId)` — resolve code ID to display name
- `getAccounts(orgSecCd, incmSecCd)` — valid accounts for org type + income/expense
- `getItems(orgSecCd, incmSecCd, accSecCd)` — valid subjects for a given account
- Hierarchical validation chain: `orgSecCd → incmSecCd → accSecCd → itemSecCd → expSecCd` (driven by `acc_rel` table)

### Account/Item Code Structure (acc_sec_cd / item_sec_cd)

`acc_book.acc_sec_cd` (계정) and `item_sec_cd` (과목) are both `codevalue.cv_id`. Their numeric ranges differ by org family and **encode meaning** — much business logic (funding-source, settlement, receipt numbering, donation limits) branches on these literal codes, so they are effectively constants:

- **후보자 계정** (`acc_sec_cd`, codeset `cs_id=10`): `82`=보조금, `83`=보조금외지원금, `84`=후보자등자산, `85`=후원회기부금 (these 4 are the funding sources — see `funding-source.ts FUNDING_SOURCE_BY_ACC_SEC_CD`). 후보자 **과목** (`cs_id=11`): `86`=선거비용, `87`=선거비용외정치자금.
- **후원회 계정** (`acc_sec_cd`, `cs_id=1`): `1`=수입, `2`=지출 — i.e. the 후원회 `acc_sec_cd` **directly encodes income(1) vs expense(2)**, unlike 후보자 where income/expense both use 82–85 and are distinguished by `incm_sec_cd`. 후원회 **과목** (`cs_id=12`): 수입 `94`=기명후원금/`95`=익명후원금/`96`=그밖의수입, 지출 `97`=기부금/`98`=후원금모금경비/`99`=인건비_기본경비/`100`=사무소설치운영비_기본경비/`101`=그밖의경비.
- Official donation 과목 codes: `94`=기명/`95`=익명/`96`=그밖의수입 (do NOT hardcode the inverse — a real bug had 95=기명 swapped; classify by 과목명 via `getName`, not cv_id).

### 재배분(Reallocation) SSOT — `buildLedgerRows` Pass 파이프라인

후보자(82~85) 거래는 원본 `acc_book`을 **불변**으로 두고 **보고 시점에만** (계정×과목)을 재조정한다. 이 재배분이 화면·Excel·HWPX·결산·.db 모든 산출물의 단일 진실원이며, 코어는 `lib/accounting/ledger-allocation.ts`의 순수 함수 `buildLedgerRows` = **Pass0→L→1→2→3→4** (v0.31.0.0):

| Pass | 파일 : export | 역할 |
|------|---------------|------|
| Pass0 | `adjust-negative-income.ts` : `adjustNegativeIncome` | 음수 수입(incm=1 ∧ acc_amt<0) → 양수 지출(incm=2) 정규화(선관위 정합) |
| PassL | `loudspeaker.ts` : `applyLoudspeakerAnchor` | 확성기(적요"확성기" ∧ 540,000) 지출을 계정 84·과목 86으로 강제 + Pass1 이동 제외(`protectIds`) |
| Pass1 | `fund-realloc.ts` : `reallocateFundSources` | 자금원별 총액(수입−지출) 부족분만 잉여 자금원으로 이동(지출만, 과목 불변). 통장 총잔액 ≥0이면 모든 자금원 최종잔액 ≥0 |
| Pass2 | `item-allocation.ts` : `allocateIncomeToItems` | 자금원 내부에서 수입을 충당 지출의 과목으로 재태깅(지출 과목 불변) |
| Pass3 | `item-balance-zero.ts` : `zeroItemBalances` | 남은 (계정×과목) 불균형을 같은 자금원 잉여 과목 수입 재배정으로 0. 자금원 총액≠0이면 강제 안 함 |
| Pass4 | `schedule-expense-dates.ts` : `scheduleExpenseDates` | 각 (계정×과목) 시트 지출일을 누계 가용액이 덮는 최초일로 뒤로만 이동(금액·계정·과목 불변) |

**두 진입점(같은 코어)**: 직접 계산·표시는 `buildLedgerRows`, .db export·수입지출부 뷰어 materialize는 `adjusted-ledger.ts buildAdjustedAccBook` → `persist-allocation.ts planAllocationPersist`(**내부에서 `buildLedgerRows` 호출**, slice0 원 id 유지 + 이동분 신규 id로 행 생성). 둘이 같은 코어라 **화면==Excel==.db** 보장(parity 회귀: `adjusted-ledger-parity.test.ts`). **불변식**: 원본 `acc_book` 불변, 자금원별 수입합·지출합·통장 총잔액 불변, 지출 과목/금액 불변(계정만 이동), 후보자만.

**Gotchas**:
- **Pass0 gross-up** (caused real user confusion): 음수 수입(흔히 내부 계정이체를 수입 +/−로 기재)을 양수 지출로 전환하면 자금원 **gross 수입이 실제 외부유입보다 부풀려져** 제출보고서에 실수입 초과로 찍힌다. 재배분 코어 버그로 오인 금지 — **데이터(음수수입) 문제**다(통장 총잔액=0이면 진짜 부족도 Pass1 엣지도 아님). `app/scripts/scan-income-gross-up.mjs`로 감지, `diagnose-income-cap.mjs`로 자금원별 수입/지출/통장잔액 진단.
- **Pass3 환급 엣지**: 환급(음수 지출)이 그 과목 수입보다 크면 과목 잔액이 구조적으로 0이 안 될 수 있다(plug 금지 — 경고 표면화 방침).
- **`funding-allocation.ts`(지출내역관리 자금원별 현황)는 재배분 미적용** — 원본 `acc_book`을 그대로 집계(`overspent` 플래그)하므로 재배분 후 산출물과 다를 수 있다. 새 보고집계 화면은 이 SSOT를 거치게 할 것.

### Receipt Number (영수증번호) Channel

`acc_book` carries two receipt fields: `rcp_no` (display string, e.g. `자(비)-1`) and `rcp_no2` (integer, for sort/dedup/maxRcpNo). The channel for both is the pure SSOT `lib/accounting/receipt-no.ts`, shared by **two consumers**: `api/acc-book` `batch_receipt` (「영수증 일괄생성」, via `assignReceiptNumbers`) and `api/system/export-sqlite` (via `fillExportReceiptNumbers`, fills missing `rcp_yn='Y'` rows at export so the Windows program doesn't fall back to a single bucket).

The display format branches **by `acc_sec_cd` alone** (no `incm_sec_cd` needed) in `formatKey`:
- 후보 자금원 (82–85): 선거비용 → `{계정약자}(비)-n` (자/후/보/외); 선거비용외 → `{계정약자}-n` (no parenthetical).
- 후원회 지출 (`acc_sec_cd===2`): `{과목약자}-n` (기/모/인/사/그 — `supporterExpenseAbbr`: 후원금모금경비→모, else first char).
- 후원회 수입 (`acc_sec_cd===1`)·기타: legacy fallback `{계정약자}({과목약자})-n` (단, **수입은 채번 생략** — 아래 참조. 스킴 C는 `formatKey` 기록용으로만 남음).

**수입은 영수증번호 생략 (v0.25.0.0, `income-receipt-no-omitted`)**: 공식 양식·`Fund_Data_*.db` 검증상 수입(`incm_sec_cd=1`)은 영수증 일련번호를 부여하지 않고 **"생략"**으로 표기한다. 표시는 `displayReceiptNo(incmSecCd, rcpNo)`(`receipt-no.ts`, 렌더 SSOT — `RECEIPT_OMITTED_LABEL="생략"`)로 화면 뷰어·reports 과목별 수입지출부 Excel·개별 수입부 Excel·HWPX 회계장부/22-4가 수입 행에 "생략"을 찍는다. `.db`/제출 TSV 등 **데이터 export는 수입 `RCP_NO`를 빈값**으로 둔다(윈도우 프로그램이 자체 "생략" 인쇄, ground truth 정합). 채번은 **지출 전용**이라 다음 두 소비처 모두 수입을 제외한다:
- **`batch_receipt`** (`assignReceiptNumbers`, input-time): 수입(`incmSecCd=1`) 요청은 즉시 no-op(채번 안 함), 지출만 per-key 채번. 수입 페이지 「영수증일괄입력」 버튼은 제거됨.
- **`fillExportReceiptNumbers`** (report/export-time, export-sqlite·재조정 뷰어·reports 과목별 수입지출부 공용): 수입을 채번/보존 대상에서 제외하고 기존 수입 번호가 있으면 빈값(`rcp_no="", rcp_no2=0`)으로 되돌린다. 지출만 (계정×과목) `formatKey` prefix로 채번 — `rcp_yn='Y'` ∧ (번호 없음 ∨ prefix가 현재 계정과 불일치[Pass1 재배분 이동조각이 원본 접두사를 물려받아 stale]). prefix 일치 수기번호는 보존(소급 재채번 금지). 이전의 "수입·지출 통합 스코프"(`receipt-no-income-expense-dedup`)는 수입을 채번하지 않으므로 수입↔지출 충돌 자체가 사라졌다. Stale 판정은 `formatKey`가 시간에 불변임을 전제. (`parseRcpNo`는 공유 prefix/seq 파서.)

### Excel Export Patterns

Two distinct export systems:
1. **Individual exports** (`/api/excel/export`) — generates 수입부/지출부 (11-column official 선관위 format) from DB data
2. **Batch report output** (`reports/page.tsx` client-side) — generates multi-sheet workbook with covers, 정치자금 수입·지출부 (13-column combined income+expense format), grouped by account+subject combo

Excel generation uses ExcelJS directly (not templates) to match official election commission form layouts. Each account/subject combination produces one sheet with both income and expense records sorted by date.

### SQLite Export/Import (선관위 Fund_Data round-trip)

`/api/system/export-sqlite` (자료백업) builds a SQLite `.db` matching the official 선관위 Windows program's schema exactly (`Fund_Master`/`Fund_Data_1` 후보자 / `Fund_Data_2` 후원회), so users can load it into that program. `/api/system/import-sqlite` ingests the same format. The DDL in the export route **must mirror the official column types** — they are stricter than our Supabase schema and the Windows program rejects mismatches on load.

**ACC_BOOK vs ACC_BOOK_BAK 분할 계약 (의도된 비대칭 — 바꾸지 말 것)**: `finalAccBook`(`route.ts` ~768)은 후보자 거래를 `allocateCandidateAccBookForExport`(= `lib/accounting/adjusted-ledger.ts buildAdjustedAccBook` = Pass0→L→1→2→3→4 자금원 재배분 + 수입 과목 재분류, 이동분 신규 고유 id — 위 「재배분 SSOT」 참조)로 **분할**해 내보낸다 — income-expense-book 뷰어·reports Excel과 **동일 분할 SSOT**라 화면·Excel·.db가 일치. 반면 `finalAccBookBak`(~775)은 `WORK_KIND`·`BAK_ID` 컬럼을 가진 **변경이력 백업**이라 분할을 적용하지 않고 **원본(실거래)** 그대로 내보낸다. 이 비대칭이 정상이며, 회귀는 `export-sqlite/export-split-contract.test.ts`(ACC_BOOK 분할 ↔ ACC_BOOK_BAK 원본)와 `adjusted-ledger-parity.test.ts`(뷰어==export 채번)가 고정한다. export 변경 시 BAK에 분할을 넣거나 ACC_BOOK 분할을 떼지 말 것.

**Critical gotcha (caused a real bug)**: the official `ACC_BOOK.ACC_INS_TYPE` is `CHAR(2)`, but the app stores 3-char 지출방법 codes (PAY_METHODS: "118", "585", ...) in `acc_ins_type`. Exporting a 3-char value into `CHAR(2)` makes the program **silently drop the entire 지출(expense) ledger** while income loads fine. The official format instead carries the pay-method code in `EXP_TYPE_CD` (integer) with `ACC_INS_TYPE` empty. `normalizeOfficialExpenseRow` in the export route fixes this per-row before insert (moves the code to `EXP_TYPE_CD`, clears `ACC_INS_TYPE`). **Second gotcha (same class)**: the export's `fetchTable` does `SELECT *`, so any Supabase `acc_book` column *not* in the official PFund2 DDL leaks into `insertRows`, which auto-uppercases unknown keys (`toUpper` fallback) into a non-existent column → `table ACC_BOOK has no column named X` aborts the whole export. `acc_time` (added in `scripts/014`, app-only HHmm 거래 시각) hit exactly this — `stripAppOnlyAccBookColumns` removes it before insert. (시분초 미사용 결정으로 `019`가 acc_time 컬럼을 DROP 완료 — 그 후 SELECT \*에 안 새므로 strip의 acc_time 항목은 no-op이나 방어용으로 유지.) When adding migrations that touch `acc_book`/`acc_book_bak`, audit the export-sqlite route. When adding fields to the SQLite export, watch for similar app↔official format divergences. **Third gotcha (customer FK orphan, `data1`/`data2` modes)**: those split-file modes used to filter `CUSTOMER` by `org_id === targetExportOrgId`, but `acc_book.cust_id` references customers across org boundaries — `org_id IS NULL` (shared) and cross-org rows. Org-filtering dropped those referenced customers, leaving FK-orphan `ACC_BOOK` rows (sql.js doesn't enforce FK, so export succeeds). The Windows program then **drops orphan rows when joining customer for the 수입·지출부**, so income/expense vanish *per account* (whichever account's counterparty was orphaned). Fix: `selectReferencedCustomers(remappedCustomer, finalAccBook, finalAccBookBak)` selects customers by the cust_ids the exported transactions actually reference. **full/master 는 "그 기관 거래처 + 그 기관 실장부(ACC_BOOK)가 참조하는 거래처"만** 내보낸다(`fetchScopedCustomers` — 다른 기관 거래처·주소는 조회하지 않음, master 는 거래를 싣지 않아도 참조 cust_id 를 따로 읽어 포함). **변경이력(ACC_BOOK_BAK)의 cust_id 는 참조 근거가 아니다** — 이력은 거래·거래처에 FK 가 없는 스냅샷이라 범위 밖 거래처를 가리킬 수 있고, 그런 이력 행은 거래처를 싣지 않고 `anonymizeOutOfScopeBakCustomers` 가 표준 익명(-999)으로 돌린다(data1/data2/restore 의 `selectReferencedCustomers` 는 이미 좁혀진 목록 안에서만 고른다). **전송 이력(ACCBOOKSEND)은 그 기관의 실제 거래 번호로만 읽고 고른다**(`selectOrgAccBookSend`) — 분할 행의 번호는 파일 안에서만 쓰는 임시 번호(기존 최대+1…)라 다른 기관의 실제 번호와 겹칠 수 있다. 실장부가 다른 기관 거래처를 직접 참조하는 경우의 처리는 DB 쪽 연결 차단과 함께 따로 다룬다(`customer-scope.test.ts` 는 그 거래처가 실리는지 여부를 정답으로 고정하지 않고 "소유·익명·실장부 참조만"이라는 정의와 FK 고아 0 만 본다). When changing CUSTOMER/ACC_BOOK export selection, always verify 0 FK orphans in the output `.db`. **Fourth gotcha (second 와 같은 종류)**: 서버 `col_organ` 의 PK 는 자동 채번 `id`(`scripts/002`)인데 공식 COL_ORGAN 에는 ID 칼럼이 없다 — `stripAppOnlyColOrganColumns` 가 export 직전에 뺀다(빼지 않으면 취합기관이 있는 기관의 백업이 `table COL_ORGAN has no column named ID` 로 전부 실패, 회귀: `export-sqlite/col-organ.test.ts`).

### Evidence File Storage

Uploaded receipt/contract images are stored in Supabase Storage (`evidence` bucket) and linked to `acc_book` entries via the `evidence_file` table:
- `/api/evidence-file` — upload to Supabase Storage + metadata to `pfam.evidence_file`
- Receipt/contract content is entered manually by users (no OCR/AI extraction).
- Max file size: 10MB. Schema: `scripts/007_evidence_file_table.sql`

### PFund2 SQLite Compatibility (백업/복구 + 선관위 호환)

`/dashboard/backup` exports/imports an org's data as a SQLite `.db` matching the official 선관위 **PFund2** program file format. The DDL and conventions live in `lib/accounting/pfund2-constants.ts` and `organ-pair.ts`.

- **Export** (`GET /api/system/export-sqlite`) builds the `.db` in memory via sql.js. The `mode` param maps 1:1 to PFund2 files:
  - `full` (default) — combined (ORGAN pair + all transactions + reference)
  - `master` — Fund_Master.db (ORGAN pair + reference + CUSTOMER, 0 transactions)
  - `data1` — Fund_Data_1.db (candidate org + only its transactions/customers)
  - `data2` — Fund_Data_2.db (supporter org + only its transactions/customers)
  - `restore` — 단일기관 보관자료 스냅샷 (`정치자금【org】보관자료_날짜시간.db`) for the program's **[자료 복구]** menu, NOT Data-folder paste. Requires `restoreOrgId` (the program's real ORG_ID — the Windows [자료 복구] inserts ORGAN by that ID as-is, so a mismatch throws `UNIQUE constraint failed: ORGAN.ORG_ID`). `buildOrganExport({singleOrgId})` emits a single ORGAN row at that ID with **no auto-generated candidate/supporter pair**; `targetExportOrgId` generalizes from data1/data2's 1/2 to arbitrary N. The backup page reads the real ORG_ID from a user-uploaded `Fund_Master.db` via `import-sqlite` dryRun (client-side, not persisted) → `matchProgramOrgId` (USERID/reg_num/org_name; UI passes org_name only since dryRun omits USERID) + dropdown override. Restore must be done while logged into that org. (`single-org-restore-export`, v0.26.0.0)
- **Import** (`POST /api/system/import-sqlite`) restores a `.db` into the selected org. `conflictPolicy`: `overwrite|skip|merge`; `dryRun=true` returns a preview (row counts, organ candidates) with no writes. Write helpers (`bulkInsert`/`bulkUpsert`/`parseConflictPolicy`) are extracted to `import-helpers.ts` (client injected → unit-testable). **BX4 (거래성 테이블은 overwrite 전용)**: CUSTOMER/ACC_BOOK/ACC_BOOK_BAK/ACCBOOKSEND/ESTATE/CUSTOMER_ADDR 는 identity PK 를 strip 하고 fresh insert 하므로 PK 충돌이 원천적으로 없다 → 과거 skip/merge 가 복구 때마다 거래·거래처를 전량 복제했다. 이제 `replaceOrgData = (conflictPolicy==="overwrite")` 로 STEP 4~9 를 가드해 **overwrite 만 거래성 테이블을 교체 import**, skip/merge 는 이들을 건너뛰고 기존 유지(기관 ORGAN·의견 OPINION 은 자연 PK upsert 라 정책 무관 갱신). backup 페이지 라벨은 "거래 유지(기관정보만 갱신)". **공용 참조코드 CODESET/CODEVALUE/ACC_REL 은 어느 정책에서도 import 하지 않는다**(전 기관 공용이라 기관 단위 복구의 대상이 아님; 파일 건수만 보고). **파일의 ORG_ID·CUST_ID·ACC_BOOK_ID 는 믿지 않는다**: 모든 기관 종속 행은 복구 대상 org 로 귀속하고, 파일의 CUSTOMER 에 없는 cust_id 는 원본 번호로 넣지 않고 공용 익명으로 연결 + 경고(파일과 서버의 번호 체계가 다름), 원 거래가 파일에 없는 변경이력의 acc_book_id 는 0. SUM_REPT·COL_ORGAN 은 PK 가 서버 일련번호라 파일의 번호를 쓰지 않고 overwrite 에서만 대상 org 분을 지우고 넣는다(**COL_ORGAN 은 `org_id` 에 고유 제약이 없어[`scripts/002`] `ON CONFLICT (org_id)` upsert 가 성립하지 않는다**). ALARM 은 PK `(year, org_id, chk_yn)` upsert(org_id 는 대상 org). **지우기 전 사전 검사(`import-sqlite/restore-preflight.ts`, 실패 시 422 `PARITY-008` — 아무것도 지우거나 쓰지 않는다)**: 복구가 공용 코드표를 쓰지 않으므로 파일이 쓰는 코드가 서버 `codevalue` 에 없으면 기관·거래처·재산 행이 FK 로 거부되고(거래처가 빠지면 그 거래는 익명이 된다) 거래의 계정·과목은 알아볼 수 없는 코드로 들어간다 — 그래서 이번 복구가 쓸 행의 `org_sec_cd`(모든 정책)·`cust_sec_cd`·`estate_sec_cd`·거래의 `acc_sec_cd`/`item_sec_cd`(overwrite, 0 이하는 "없음"이라 제외)가 코드표에 모두 있어야 시작한다. 응답 `error.message` 에 빠진 코드 목록과 "관리자가 코드표에 먼저 등록" 안내가 들어가고(backup 페이지는 message 만 보여 준다) `error.details.missingCodes` 에 구조화돼 실린다. dryRun 미리보기는 같은 사유를 `warnings` 로 보여 준다(200). **새 codevalue FK 칼럼이나 코드표 참조 칼럼을 복구 대상에 추가하면 `collectRequiredCodes` 에도 넣을 것.** 파일의 익명 거래처(번호 ≤ 0 또는 이름이 **정확히** '익명' — 파일에는 거래처의 org_id 가 없어 이름으로 가리며, 공백을 다듬지 않는다: '익명 ' 같은 이름은 그 기관 거래처로 복구한다)는 새로 만들지 않고 공용 익명에 잇는다(파일 내용으로 공용 행을 쓰지 않고, 그 행의 주소 이력도 싣지 않는다) — 그 행에 연락처·주소 이력처럼 이으면 사라지는 내용이 있으면 같은 422. 단 서버의 공용 익명이 같은 값·같은 내용의 주소 이력을 이미 갖고 있으면 사라지는 것이 없으므로 막지 않는다(복구는 공용 익명과 그 주소 이력을 지우지 않는다 — 자체 백업이 걸리면 안 된다). **overwrite 는 "대상 org 자료를 지우고 넣는다"(원자적이지 않다)**: 사전 검사가 못 거른 오류로 중간에 실패한 행은 건너뛰고(`ok:true`) report 의 `skipped` 와 `warnings`("일부 자료가 들어가지 않았습니다: …")로 알리며, 지운 거래에 딸린 증빙 연결(`evidence_file`)은 CASCADE 로 함께 사라진다. 대상 기관의 옛 거래처를 다른 기관 장부가 참조하면 그 거래처 삭제가 통째로 실패해 옛 거래처가 남는다(파일의 자료는 그대로 들어간다). 원자적 복구·증빙 보존·동시 복구 방지·기관 소유 익명 구분·다른 기관이 참조하는 거래처 정리는 복구 재설계 후속 과제다.
- **organ-pair.ts** maps Supabase `org_id` ↔ PFund2 export `ORG_ID` (1=candidate, 2=supporter) via candidate↔supporter pairing. `remapOrgId` rewrites org-dependent rows for export.
- **PFund2 CUSTOMER has no ORG_ID column** — so export strips `customer.org_id` and, for `data1`/`data2`, filters customers to the target org. The standard anonymous customer (`CUST_ID=-999`) is guaranteed by `PFUND2_ENSURE_ANONYMOUS_CUSTOMER_SQL`.
- **parity-errors.ts** defines structured PFund2-compat error codes (missing credentials, invalid SQLite header, conflict policy, etc.).

### Expense Type Architecture

3-level expense type hierarchy shared across expense page, document-register, and wizard:
- `lib/expense-types.ts` — single source of truth (ELECTION_EXP_TYPES, NON_ELECTION_EXP_TYPES)
- `detectItemCategory(expGroup1)` — determines 선거비용 vs 선거비용외 from expense type name
- Never duplicate this data in page files — always import from the shared module

### Auth Flow

**앱 비밀번호 잠금(오너 1인 사용, Supabase Auth 미사용)**: `/login`에서 `APP_PASSWORD`와 비교(`POST /api/app-auth/login`) → `APP_SESSION_SECRET`으로 HMAC 서명한 httpOnly 쿠키(`pfam_session`, `lib/app-auth/token.ts`) → `src/middleware.ts`가 전체 경로를 보호(페이지는 /login 리다이렉트, API 401). 서명 키는 `APP_SESSION_SECRET`+`APP_PASSWORD`(비밀번호 교체 시 기존 세션 무효). 서버의 사용자 id 는 고정 오너 id `APP_OWNER_USER_ID`(기존 `user_organ.user_id` 그대로 — **그 auth 사용자를 지우면 `user_organ` CASCADE 로 소속 전부 소실**) — `getAppSessionUser()`(`lib/app-auth/server.ts`)가 `requireOrgMembership`/`requireUser`의 인증 단계. **브라우저 Supabase 클라이언트(`lib/supabase/client.ts`)는 같은 출처 프록시 `/api/db/rest/v1/*`로 나가고 서버가 service_role 로 전달**(rest/v1·pfam 스키마만, RPC 는 허용 목록 `finalize_settlement`만 — 브라우저에서 새 RPC 를 부르려면 `api/db/[...path]/route.ts` `ALLOWED_RPCS`에 추가) — 브라우저에 키 없음, RLS 대신 앱 세션이 방어선. Select organization (multi-org via `user_organ`) → Zustand `auth` store persists `{ user, orgId, orgSecCd, orgName, orgType, acctName }` to localStorage.

### Environment Variables

```
NEXT_PUBLIC_SUPABASE_URL        # Supabase project URL
NEXT_PUBLIC_SUPABASE_ANON_KEY   # (브라우저 직접 조회 없음 — 남아 있는 참조용)
SUPABASE_SERVICE_ROLE_KEY       # Server-only, bypasses RLS (required for API routes)
EPOST_API_KEY                   # 우정사업본부 address search API
APP_PASSWORD                    # 앱 잠금 비밀번호(12자 이상)
APP_SESSION_SECRET              # 세션 쿠키 서명 비밀(32자 이상)
APP_OWNER_USER_ID               # 오너의 기존 Supabase 사용자 UUID(user_organ.user_id)
```

`.env.local` holds these (gitignored via `.env*.local`); 이름 목록은 `app/.env.example`. Schema changes require running the migration SQL in Supabase manually before deploying code that depends on it.

### Deployment

Merging to `main` auto-deploys to **Vercel production** (`political-fund-accounting-managemen.vercel.app`). PR checks include the Vercel preview build (gate) and GitGuardian. There is a single Supabase project — no separate staging/test DB, so schema migrations touch production directly (design migrations to be additive/reversible).

### Reference Documents

- `PROGRAM_DESIGN.md` — Comprehensive 4700-line design doc (schema, ERD, business rules, implementation phases)
- `FORM_TEMPLATES.md` — Form layout specifications
- `RAG/` — 80+ markdown files extracted from election commission PDFs (선거비용보전안내서, 정치관계법 사례집, 회계관리 매뉴얼)
- `docs/` — PDCA documentation (plan → design → analysis → report) per feature, archived under `docs/archive/YYYY-MM/` once complete

## Code Review Rules

- Confirm that the automatic Codex code and security reviews both completed for the full SHA of the latest PR commit. Use the automatic re-review after a push and avoid duplicate review requests.
- The original worker verifies findings against the change, fixes confirmed issues, reruns the relevant local checks, and pushes the fixes. Confirm both Codex reviews again on the new commit and verify that no review findings or threads remain unresolved.
- Record local commands and results against the tested SHA. For documentation-only changes, run the applicable documentation checks and record any application tests omitted. Report GitHub CI separately, including the Vercel preview build and GitGuardian, and call out missing, pending, or failed checks.
- Review affected accounting changes for won totals, accounting-period boundaries, and supporting evidence. Check organization isolation and migration reversibility when the change touches data access or the schema.
- Ask the owner for a merge decision once both reviews, thread resolution, local validation, and required PR checks are confirmed on the current head. The owner approves and performs the merge.

## Design System
Always read DESIGN.md before making any visual or UI decisions.
All font choices, colors, spacing, and aesthetic direction are defined there.
Do not deviate without explicit user approval.
In QA mode, flag any code that doesn't match DESIGN.md.

## Skill routing

When the user's request matches an available skill, ALWAYS invoke it using the Skill
tool as your FIRST action. Do NOT answer directly, do NOT use other tools first.
The skill has specialized workflows that produce better results than ad-hoc answers.

Key routing rules:
- Product ideas, "is this worth building", brainstorming → invoke office-hours
- Bugs, errors, "why is this broken", 500 errors → invoke investigate
- Ship, deploy, push, create PR → invoke ship
- QA, test the site, find bugs → invoke qa
- Code review, check my diff → invoke review
- Update docs after shipping → invoke document-release
- Weekly retro → invoke retro
- Design system, brand → invoke design-consultation
- Visual audit, design polish → invoke design-review
- Architecture review → invoke plan-eng-review
- Save progress, checkpoint, resume → invoke checkpoint
- Code quality, health check → invoke health
