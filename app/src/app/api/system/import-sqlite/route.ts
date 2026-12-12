import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, serviceKeyMissingResponse } from "@/lib/api/service-client";
import {
  requireOrgMembership,
  type MembershipQueryClient,
} from "@/lib/api/require-org-membership";
import initSqlJs from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import { parseOrganImport, type ExportOrganRow } from "@/lib/accounting/organ-pair";
import { ParityError, ParityErrors } from "@/lib/accounting/parity-errors";
import { computeBalances } from "@/lib/accounting/settlement-calc";
import {
  parseConflictPolicy,
  bulkInsert,
  bulkUpsert,
} from "@/lib/accounting/import-helpers";
import {
  resolveAnonymousCustId,
  type AnonymousCustomerClient,
} from "@/app/api/acc-book/anonymous-customer";
import {
  checkRestoreBlockers,
  describeBlockers,
  hasBlockers,
  isAnonymousFileCustomer,
  pickOrganRows,
  type CodeLookupClient,
  type RestoreSource,
} from "./restore-preflight";

const supabase = createServiceClient();

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

/** 전 기관 공용 참조 테이블 — 자료복구(import)가 쓰거나 지우지 않는다. */
const SHARED_REFERENCE_TABLES = ["CODESET", "CODEVALUE", "ACC_REL"] as const;
const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "utf-8");

function isValidSqliteHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < SQLITE_MAGIC.length) return false;
  const head = new Uint8Array(buffer, 0, SQLITE_MAGIC.length);
  for (let i = 0; i < SQLITE_MAGIC.length; i++) {
    if (head[i] !== SQLITE_MAGIC[i]) return false;
  }
  return true;
}

// Reverse mapping: SQLite UPPER_CASE → PostgreSQL snake_case
const REVERSE_COL_MAP: Record<string, string> = {
  ORG_ID: "org_id", ORG_SEC_CD: "org_sec_cd", ORG_NAME: "org_name",
  REG_NUM: "reg_num", REG_DATE: "reg_date", POST: "post", ADDR: "addr",
  ADDR_DETAIL: "addr_detail", TEL: "tel", FAX: "fax", REP_NAME: "rep_name",
  ACCT_NAME: "acct_name", COMM: "comm", USERID: "userid", PASSWD: "passwd",
  HINT1: "hint1", HINT2: "hint2", ORG_ORDER: "org_order",
  PRE_ACC_FROM: "pre_acc_from", PRE_ACC_TO: "pre_acc_to",
  ACC_FROM: "acc_from", ACC_TO: "acc_to", CODE_DATE: "code_date",
  CUST_ID: "cust_id", CUST_SEC_CD: "cust_sec_cd", NAME: "name",
  JOB: "job", SIDO: "sido", BIGO: "bigo", CUST_ORDER: "cust_order",
  CUST_SEQ: "cust_seq",
  ACC_BOOK_ID: "acc_book_id", INCM_SEC_CD: "incm_sec_cd",
  ACC_SEC_CD: "acc_sec_cd", ITEM_SEC_CD: "item_sec_cd",
  EXP_SEC_CD: "exp_sec_cd", ACC_DATE: "acc_date", CONTENT: "content",
  ACC_AMT: "acc_amt", RCP_YN: "rcp_yn", RCP_NO: "rcp_no",
  RCP_NO2: "rcp_no2", ACC_SORT_NUM: "acc_sort_num",
  ACC_INS_TYPE: "acc_ins_type", ACC_PRINT_OK: "acc_print_ok",
  BIGO2: "bigo2", RETURN_YN: "return_yn", EXP_TYPE_CD: "exp_type_cd",
  EXP_GROUP1_CD: "exp_group1_cd", EXP_GROUP2_CD: "exp_group2_cd",
  EXP_GROUP3_CD: "exp_group3_cd",
  BAK_ID: "bak_id", WORK_KIND: "work_kind",
  SEND_DATE: "send_date",
  ESTATE_ID: "estate_id", ESTATE_SEC_CD: "estate_sec_cd",
  KIND: "kind", QTY: "qty", AMT: "amt", REMARK: "remark",
  ESTATE_ORDER: "estate_order",
  AUDIT_FROM: "audit_from", AUDIT_TO: "audit_to", OPINION: "opinion",
  PRINT_01: "print_01", POSITION: "position",
  JUDGE_FROM: "judge_from", JUDGE_TO: "judge_to",
  INCM_FROM: "incm_from", INCM_TO: "incm_to",
  ESTATE_AMT: "estate_amt", IN_AMT: "in_amt", CM_AMT: "cm_amt",
  BALANCE_AMT: "balance_amt", PRINT_02: "print_02",
  COMM_DESC: "comm_desc", COMM_NAME01: "comm_name01",
  COMM_NAME02: "comm_name02", COMM_NAME03: "comm_name03",
  COMM_NAME04: "comm_name04", COMM_NAME05: "comm_name05",
  ACC_TITLE: "acc_title", ACC_DOCY: "acc_docy",
  ACC_DOCNUM: "acc_docnum", ACC_FDATE: "acc_fdate",
  ACC_COMM: "acc_comm", ACC_TORGNM: "acc_torgnm",
  ACC_BORGNM: "acc_borgnm", ACC_REPNM: "acc_repnm",
  CS_ID: "cs_id", CS_NAME: "cs_name", CS_ACTIVEFLAG: "cs_activeflag",
  CS_COMMENT: "cs_comment",
  CV_ID: "cv_id", CV_NAME: "cv_name", CV_ORDER: "cv_order",
  CV_COMMENT: "cv_comment", CV_ETC: "cv_etc", CV_ETC2: "cv_etc2",
  CV_ETC3: "cv_etc3", CV_ETC4: "cv_etc4", CV_ETC5: "cv_etc5",
  CV_ETC6: "cv_etc6", CV_ETC7: "cv_etc7", CV_ETC8: "cv_etc8",
  CV_ETC9: "cv_etc9", CV_ETC10: "cv_etc10",
  ACC_REL_ID: "acc_rel_id", INPUT_YN: "input_yn", ACC_ORDER: "acc_order",
  SUM_REPT_ID: "sum_rept_id",
  COL_01: "col_01", COL_02: "col_02", COL_03: "col_03",
  COL_04: "col_04", COL_05: "col_05", COL_06: "col_06",
  COL_07: "col_07", COL_08: "col_08", COL_09: "col_09",
  COL_10: "col_10", COL_11: "col_11", COL_12: "col_12",
  COL_13: "col_13", COL_14: "col_14", COL_15: "col_15",
  COL_16: "col_16", COL_17: "col_17", COL_18: "col_18",
  COL_19: "col_19", COL_20: "col_20", COL_21: "col_21",
  COL_22: "col_22", COL_23: "col_23", COL_24: "col_24",
  COL_25: "col_25", COL_26: "col_26", COL_27: "col_27",
  COL_28: "col_28", COL_29: "col_29", COL_30: "col_30",
  COL_31: "col_31", COL_32: "col_32", COL_33: "col_33",
  STATUS: "status", YEAR: "year", TYPE: "type", CHK_YN: "chk_yn",
};

function toLower(col: string): string {
  return REVERSE_COL_MAP[col] || col.toLowerCase();
}

// Columns that are INTEGER/NUMERIC in PostgreSQL — empty strings must become null
const INTEGER_COLS = new Set([
  "org_id", "org_sec_cd", "org_order", "cust_id", "cust_sec_cd", "sido",
  "cust_order", "cust_seq", "acc_book_id", "incm_sec_cd", "acc_sec_cd",
  "item_sec_cd", "exp_sec_cd", "acc_amt", "rcp_no2", "acc_sort_num",
  "exp_type_cd", "bak_id", "work_kind", "estate_id", "estate_sec_cd",
  "qty", "amt", "estate_order", "estate_amt", "in_amt", "cm_amt",
  "balance_amt", "cs_id", "cv_id", "cv_order", "acc_rel_id", "acc_order",
  "sum_rept_id", "org_sec_cd", "type",
  "col_01", "col_02", "col_03", "col_04", "col_05", "col_06",
  "col_07", "col_08", "col_09", "col_10", "col_11", "col_12",
  "col_13", "col_14", "col_15", "col_16", "col_17", "col_18",
  "col_19", "col_20", "col_21", "col_22", "col_23", "col_24",
  "col_25", "col_26", "col_27", "col_28", "col_29", "col_30",
  "col_31", "col_32", "col_33",
]);

// Columns that are NOT NULL text in PostgreSQL — keep empty strings as ""
const NOT_NULL_TEXT_COLS = new Set([
  "org_name", "reg_num", "cv_name", "kind", "content", "remark",
  "input_yn", "rcp_yn", "acc_date", "name",
]);

/**
 * Sanitize a value: empty strings → null for integer columns,
 * but preserve "" for NOT NULL text columns.
 */
function sanitize(col: string, val: unknown): unknown {
  if (val === "" && INTEGER_COLS.has(col)) return null;
  if (val === "" && NOT_NULL_TEXT_COLS.has(col)) return ""; // keep for NOT NULL text
  if (val === "") return null;
  return val;
}

/**
 * Read all rows from a SQLite table, converting column names to snake_case.
 * Optionally strip columns listed in `stripCols`.
 */
function readSqliteTable(
  dbInstance: InstanceType<Awaited<ReturnType<typeof initSqlJs>>["Database"]>,
  tableName: string,
  stripCols: string[] = []
): Record<string, unknown>[] {
  try {
    const results = dbInstance.exec(`SELECT * FROM ${tableName}`);
    if (!results || results.length === 0) return [];

    const { columns, values } = results[0];
    const stripSet = new Set(stripCols);
    return values.map((row) => {
      const obj: Record<string, unknown> = {};
      columns.forEach((col, i) => {
        const pgCol = toLower(col);
        if (!stripSet.has(pgCol)) {
          obj[pgCol] = sanitize(pgCol, row[i]);
        }
      });
      return obj;
    });
  } catch {
    return [];
  }
}

export async function POST(request: NextRequest) {
  // service_role 키가 없으면 여기서 JSON 500 으로 멈춘다(뒤의 조회가 예외를 던지기 전에).
  const keyMissing = serviceKeyMissingResponse();
  if (keyMissing) return keyMissing;

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const orgId = formData.get("orgId") as string | null;
    const dryRun = formData.get("dryRun") === "true";
    const conflictPolicyRaw = formData.get("conflictPolicy") as string | null;

    if (!file) {
      return NextResponse.json({ error: "file required" }, { status: 400 });
    }

    if (!file.name.endsWith(".db")) {
      return NextResponse.json({ error: ".db 파일만 업로드 가능합니다" }, { status: 400 });
    }

    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: `파일 크기가 ${MAX_FILE_SIZE / 1024 / 1024}MB를 초과합니다` },
        { status: 413 },
      );
    }

    if (!orgId) {
      return NextResponse.json({ error: "orgId required" }, { status: 400 });
    }

    // 인가: 로그인 + 해당 org 소속 검증(IDOR 방어 — 타 기관 데이터 파괴·overwrite 차단).
    const auth = await requireOrgMembership(orgId, supabase as unknown as MembershipQueryClient);
    if (!auth.ok) return auth.response;

    const conflictPolicy = parseConflictPolicy(conflictPolicyRaw);

    const numOrgId = Number(orgId);

    const buffer = await file.arrayBuffer();

    if (!isValidSqliteHeader(buffer)) {
      throw ParityErrors.sqliteHeaderInvalid({ filename: file.name });
    }

    const wasmPath = path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm");
    const wasmBinary = readFileSync(wasmPath);
    const SQL = await initSqlJs({ wasmBinary });
    const db = new SQL.Database(new Uint8Array(buffer));

    // Verify valid SQLite file
    const tablesResult = db.exec("SELECT name FROM sqlite_master WHERE type='table'");
    if (!tablesResult || tablesResult.length === 0) {
      db.close();
      return NextResponse.json({ error: "유효한 데이터가 없는 .db 파일입니다" }, { status: 400 });
    }
    const existingTables = new Set(tablesResult[0].values.map((r) => String(r[0])));

    // 거래·거래처·재산을 새로 싣는 것은 전체 교체(overwrite)뿐이다(아래 STEP 1 설명 참조).
    const replaceOrgData = conflictPolicy === "overwrite";

    // ──────────────────────────────────────────────────────
    // 사전 검사 — 아무것도 지우거나 쓰기 전에 한다.
    // 복구는 공용 코드표를 쓰지 않으므로(STEP 2) 파일이 쓰는 코드가 서버 코드표에 없으면 기관·
    // 거래처·재산 행이 FK 로 거부되고(거래처가 빠지면 그 거래는 익명으로 바뀐다) 거래의 계정·과목은
    // 알아볼 수 없는 코드로 들어간다. 또 익명 거래처 행에 실린 내용은 공용 익명으로 이으면서
    // 사라진다. 이런 파일은 시작하지 않고 422 로 알린다(restore-preflight.ts).
    // ──────────────────────────────────────────────────────
    const readIfPresent = (table: string) =>
      existingTables.has(table) ? readSqliteTable(db, table) : [];
    const source: RestoreSource = {
      organ: readIfPresent("ORGAN"),
      customer: readIfPresent("CUSTOMER"),
      customerAddr: readIfPresent("CUSTOMER_ADDR"),
      accBook: readIfPresent("ACC_BOOK"),
      estate: readIfPresent("ESTATE"),
      codevalue: readIfPresent("CODEVALUE"),
    };
    let sharedAnonymous: Record<string, unknown> | null = null;
    let sharedAnonymousAddr: Record<string, unknown>[] = [];
    if (replaceOrgData) {
      const { data: anonRows, error: anonErr } = await supabase
        .from("customer")
        .select("cust_id, reg_num, job, tel, post, addr, addr_detail, fax, bigo")
        .eq("name", "익명")
        .is("org_id", null)
        .order("cust_id", { ascending: true })
        .limit(1);
      if (anonErr) throw new Error(`익명 거래처 조회 실패: ${anonErr.message}`);
      sharedAnonymous = anonRows?.[0] ?? null;
      // 공용 익명의 주소 이력은 복구가 지우지 않는다 — 파일의 익명 행에 실린 이력이 여기 이미
      // 같은 내용으로 있으면 사라지는 것이 없으므로 막지 않는다.
      if (sharedAnonymous && source.customerAddr.length > 0) {
        const { data: addrRows, error: addrErr } = await supabase
          .from("customer_addr")
          .select("cust_seq, reg_date, tel, post, addr, addr_detail")
          .eq("cust_id", sharedAnonymous.cust_id as number);
        if (addrErr) throw new Error(`익명 거래처 주소 이력 조회 실패: ${addrErr.message}`);
        sharedAnonymousAddr = addrRows ?? [];
      }
    }
    const blockers = await checkRestoreBlockers(supabase as unknown as CodeLookupClient, source, {
      replaceOrgData,
      sharedAnonymous,
      sharedAnonymousAddr,
    });

    // ──────────────────────────────────────────────────────
    // DRY RUN: parseOrganImport로 후보자/후원회 페어 + 행 개수 미리보기만
    // ──────────────────────────────────────────────────────
    if (dryRun) {
      const preview: Record<string, number> = {};
      for (const t of ["ORGAN", "CUSTOMER", "ACC_BOOK", "ACC_BOOK_BAK", "ESTATE", "OPINION", "ACC_REL", "CODESET", "CODEVALUE", "SUM_REPT", "COL_ORGAN", "ALARM", "ACCBOOKSEND"]) {
        if (existingTables.has(t)) {
          const r = db.exec(`SELECT COUNT(*) FROM ${t}`);
          preview[t] = r?.[0]?.values?.[0]?.[0] as number ?? 0;
        }
      }

      // ORGAN 행을 ExportOrganRow 형태로 추출
      let organCandidates: ReturnType<typeof parseOrganImport> = { candidates: [] };
      if (existingTables.has("ORGAN")) {
        const orgResult = db.exec("SELECT * FROM ORGAN");
        if (orgResult && orgResult.length > 0) {
          const { columns, values } = orgResult[0];
          const rows: ExportOrganRow[] = values.map((row) => {
            const obj = {} as Record<string, unknown>;
            columns.forEach((col, i) => {
              obj[col.toUpperCase()] = row[i];
            });
            return obj as unknown as ExportOrganRow;
          });
          organCandidates = parseOrganImport(rows);
        }
      }

      db.close();
      return NextResponse.json({
        ok: true,
        summary: {
          dryRun: true,
          conflictPolicy,
          rowCounts: preview,
          organCandidates: organCandidates.candidates.map((c) => ({
            source: c.source,
            exportOrgId: c.exportOrgId,
            org_sec_cd: c.organ.org_sec_cd,
            org_name: c.organ.org_name,
            reg_num: c.organ.reg_num,
          })),
        },
        // 미리보기에서도 같은 사전 검사 결과를 보여 준다(실제 복구는 이 상태로는 시작되지 않는다).
        warnings: [
          ...(organCandidates.conflictReason
            ? [`organ_parse_warning: ${organCandidates.conflictReason}`]
            : []),
          ...describeBlockers(blockers),
        ],
        errors: [],
      });
    }

    if (hasBlockers(blockers)) {
      db.close();
      throw ParityErrors.restorePrecheckFailed(
        ["복구를 시작하지 않았습니다. 기존 자료는 그대로입니다.", ...describeBlockers(blockers)].join("\n"),
        { ...blockers },
      );
    }

    // 공용 익명 정본(org_id NULL ∧ name='익명') — acc-book API 와 같은 헬퍼. 거래를 싣는 전체
    // 교체에서만 필요하다. 없어서 만들어야 할 때 실패하면 지우기 전에 멈추도록 여기서 구한다.
    const anonCustId: number = replaceOrgData
      ? await resolveAnonymousCustId(supabase as unknown as AnonymousCustomerClient)
      : 0;

    const report: Record<string, { imported: number; skipped: number; error?: string }> = {};
    const warnings: string[] = [];
    let totalImported = 0;

    // ──────────────────────────────────────────────────────
    // STEP 1: conflictPolicy에 따라 기존 데이터 처리
    // - overwrite (기본): org 거래성 데이터(거래·거래처·재산·백업)를 삭제 후 재삽입 (full replace)
    // - skip/merge: 거래성 데이터는 기존 유지(import 건너뜀), 기관정보·의견만 갱신.
    //   (공용 참조코드 CODESET/CODEVALUE/ACC_REL 은 어느 정책에서도 건드리지 않는다 — STEP 2)
    //
    // ⚠️ BX4: CUSTOMER/ACC_BOOK/ESTATE 등은 identity PK 를 strip 하고 fresh insert 하므로
    //   PK 충돌이 원천적으로 없어(자연키 없음) skip/merge 여도 "중복 판정"이 불가능했다.
    //   → 과거엔 복구할 때마다 거래·거래처가 전량 복제됐다. 안전한 자연키가 없으므로
    //   skip/merge 는 거래성 테이블 import 자체를 건너뛰어 기존 자료를 보존한다(STEP 4~9 가드).
    //   거래 자료를 새로 불러오려면 overwrite(전체 교체)를 쓴다.
    // ──────────────────────────────────────────────────────
    if (replaceOrgData) {
      // S4: overwrite 는 **대상 org 만** 교체한다. customer_addr(cust_id만)·accbooksend(acc_book_id만)는
      //   org_id 컬럼이 없어 대상 org 의 참조 id 로 스코프한다. 과거 전역 삭제(gt 0)는 다기관 환경에서
      //   타 org 거래처·주소·전송이력을 지웠다(공유 익명 org_id NULL 도 삭제됐다).
      const { data: orgCusts } = await supabase
        .from("customer").select("cust_id").eq("org_id", numOrgId);
      const orgCustIds = (orgCusts ?? []).map((c) => c.cust_id as number);
      const { data: orgAccBooks } = await supabase
        .from("acc_book").select("acc_book_id").eq("org_id", numOrgId);
      const orgAccBookIds = (orgAccBooks ?? []).map((a) => a.acc_book_id as number);

      // 지우지 못한 기존 자료는 새 자료와 겹쳐 남는다(예: 다른 기관의 장부가 참조하는 거래처는
      // FK 로 삭제가 거부된다) — 조용히 넘기지 않고 경고로 알린다.
      const deleteFailures: string[] = [];
      const deleted = async (label: string, query: PromiseLike<{ error: unknown }>) => {
        const { error } = await query;
        if (error && !deleteFailures.includes(label)) deleteFailures.push(label);
      };

      // id 목록이 크면 URL 길이 제한을 피하려 청크로 삭제.
      const deleteInChunks = async (label: string, table: string, col: string, ids: number[]) => {
        const CHUNK = 500;
        for (let i = 0; i < ids.length; i += CHUNK) {
          await deleted(label, supabase.from(table).delete().in(col, ids.slice(i, i + CHUNK)));
        }
      };

      // accbooksend 는 acc_book 삭제 전에(참조 id 유효할 때) 먼저 지운다.
      await deleteInChunks("전송 이력", "accbooksend", "acc_book_id", orgAccBookIds);
      await deleted("변경이력", supabase.from("acc_book_bak").delete().eq("org_id", numOrgId));
      await deleted("거래", supabase.from("acc_book").delete().eq("org_id", numOrgId));
      await deleted("재산", supabase.from("estate").delete().eq("org_id", numOrgId));
      await deleted("의견", supabase.from("opinion").delete().eq("org_id", numOrgId));
      // customer_addr 는 customer 삭제 전에(cust_id 유효할 때) 먼저 지운다. 공유 익명(org_id NULL)은 유지.
      await deleteInChunks("거래처 주소 이력", "customer_addr", "cust_id", orgCustIds);
      await deleted("거래처", supabase.from("customer").delete().eq("org_id", numOrgId));
      // 기관 행은 소속(user_organ) 등이 참조해 지워지지 않는다 — STEP 3 에서 내용만 갱신한다.
      await supabase.from("organ").delete().eq("org_id", numOrgId);

      if (deleteFailures.length > 0) {
        warnings.push(
          `기존 자료 중 지우지 못한 것이 있습니다: ${deleteFailures.join(", ")}. ` +
          `지우지 못한 행(예: 다른 기관의 장부가 쓰는 거래처)은 그대로 남아 복구한 자료와 함께 보입니다. ` +
          `복구 결과를 확인하세요.`,
        );
      }
    } else {
      warnings.push(
        `conflictPolicy=${conflictPolicy}: 거래·거래처·재산·백업은 기존 자료를 유지합니다(import 안 함). ` +
        `기관정보·의견만 갱신됩니다. 거래 자료를 새로 불러오려면 '전체 교체(overwrite)'를 사용하세요.`,
      );
    }

    // ──────────────────────────────────────────────────────
    // STEP 2: 공용 참조 테이블(CODESET / CODEVALUE / ACC_REL)은 복구하지 않는다.
    // 이 셋은 org_id 가 없는 **전 기관 공용** 자료라 기관 단위 복구의 대상이 아니다.
    // 업로드 파일의 내용은 읽기만 하고(건수 보고) 서버의 코드표는 그대로 둔다.
    // ──────────────────────────────────────────────────────
    for (const sharedTable of SHARED_REFERENCE_TABLES) {
      if (!existingTables.has(sharedTable)) continue;
      report[sharedTable] = {
        imported: 0,
        skipped: readSqliteTable(db, sharedTable).length,
        error: "공용 참조코드는 복구 대상이 아님(기존 유지)",
      };
    }

    // ──────────────────────────────────────────────────────
    // STEP 3: ORGAN — update existing org with data from SQLite
    // 페어(후보자+후원회)면 후원회 행은 organ 본 컬럼에, 후보자 행은 candidate_*에 매핑.
    // We don't create a new org; instead update the target org (numOrgId)
    // ──────────────────────────────────────────────────────
    let organFailure: string | null = null;
    if (existingTables.has("ORGAN")) {
      const rows = readSqliteTable(db, "ORGAN");
      if (rows.length > 0) {
        // 후보자 vs 후원회 분류 (SSOT: organ-pair.ts — 코드 누락 시 후원회가
        // 단일 org로 잘못 분류되어 ORG_ID·페어가 어긋나므로 공유 상수를 사용).
        // 단일 organ뿐이면 그 행을 main organ에 update. 사전 검사와 같은 선택 규칙을 쓴다.
        const { mainRow, candidateRow } = pickOrganRows(rows);
        const organUpdate: Record<string, unknown> = { ...mainRow };
        delete organUpdate.org_id;

        // 페어인 경우 후보자 행을 candidate_* 컬럼에 매핑
        if (candidateRow) {
          organUpdate.candidate_org_name = candidateRow.org_name ?? null;
          organUpdate.candidate_reg_num = candidateRow.reg_num ?? null;
          organUpdate.candidate_reg_date = candidateRow.reg_date ?? null;
          organUpdate.candidate_post = candidateRow.post ?? null;
          organUpdate.candidate_addr = candidateRow.addr ?? null;
          organUpdate.candidate_addr_detail = candidateRow.addr_detail ?? null;
          organUpdate.candidate_tel = candidateRow.tel ?? null;
          organUpdate.candidate_fax = candidateRow.fax ?? null;
          organUpdate.candidate_rep_name = candidateRow.rep_name ?? null;
          organUpdate.candidate_acct_name = candidateRow.acct_name ?? null;
          organUpdate.candidate_userid = candidateRow.userid ?? null;
          organUpdate.candidate_passwd = candidateRow.passwd ?? null;
          organUpdate.candidate_hint1 = candidateRow.hint1 ?? null;
          organUpdate.candidate_hint2 = candidateRow.hint2 ?? null;
        }

        const { error } = await supabase.from("organ").update(organUpdate).eq("org_id", numOrgId);
        if (error) {
          report.ORGAN = { imported: 0, skipped: 1, error: error.message };
          organFailure = error.message;
        } else {
          report.ORGAN = {
            imported: candidateRow ? 2 : 1,
            skipped: 0,
            ...(candidateRow ? { error: "후보자 정보를 candidate_* 컬럼에 저장" } : {}),
          };
          totalImported += candidateRow ? 2 : 1;
        }
      }
    }

    // ──────────────────────────────────────────────────────
    // STEP 4: CUSTOMER — strip identity PK, insert fresh
    // Build old→new cust_id mapping for FK references
    // ──────────────────────────────────────────────────────
    const custIdMap = new Map<number, number>(); // old_cust_id → new_cust_id
    // 파일의 익명 거래처 번호 — 새로 만들지 않고 공용 익명에 잇는다(파일의 내용으로 공용 행을 쓰지 않는다).
    const anonymousFileCustIds = new Set<number>();
    // 파일에는 있는데 등록에 실패한 거래처 번호(사전 검사로 못 거른 오류).
    const failedFileCustIds = new Set<number>();
    // 지운 뒤에 들어가지 못한 행 — 응답은 200 이지만 경고로 반드시 알린다.
    const writeFailures: string[] = [];

    if (replaceOrgData && existingTables.has("CUSTOMER")) {
      const rawRows = readSqliteTable(db, "CUSTOMER"); // includes cust_id
      let imported = 0;
      let skipped = 0;
      let firstError: string | undefined;

      for (const row of rawRows) {
        const oldCustId = row.cust_id as number;
        if (isAnonymousFileCustomer(row)) {
          anonymousFileCustIds.add(oldCustId);
          continue;
        }
        // 복구 대상 org로 귀속 (011).
        const insertRow: Record<string, unknown> = { ...row, org_id: numOrgId };
        delete insertRow.cust_id; // strip identity column

        const { data, error } = await supabase
          .from("customer")
          .insert(insertRow)
          .select("cust_id")
          .single();

        if (error) {
          skipped++;
          failedFileCustIds.add(oldCustId);
          firstError ??= error.message;
        } else {
          imported++;
          custIdMap.set(oldCustId, (data as { cust_id: number }).cust_id);
        }
      }

      report.CUSTOMER = { imported, skipped, ...(firstError ? { error: firstError } : {}) };
      totalImported += imported;
      if (skipped > 0) writeFailures.push(`거래처 ${skipped}건`);
    } else if (existingTables.has("CUSTOMER")) {
      report.CUSTOMER = { imported: 0, skipped: readSqliteTable(db, "CUSTOMER").length, error: "기존 유지(overwrite 아님)" };
    }

    // ──────────────────────────────────────────────────────
    // STEP 5: CUSTOMER_ADDR — remap cust_id (overwrite 전용 — custIdMap 이 비면 자동 무동작이나 명시 가드)
    // ──────────────────────────────────────────────────────
    if (replaceOrgData && existingTables.has("CUSTOMER_ADDR")) {
      // 파일의 익명 거래처에 딸린 주소 이력은 싣지 않는다 — 공용 익명의 이력은 서버 것을 그대로 두며,
      // 파일의 것이 서버에 이미 같은 내용으로 있음은 사전 검사에서 확인했다(빠진 행으로 세지 않는다).
      const rows = readSqliteTable(db, "CUSTOMER_ADDR").filter(
        (r) => !anonymousFileCustIds.has(r.cust_id as number),
      );
      const remapped = rows
        .map((r) => {
          const newCustId = custIdMap.get(r.cust_id as number);
          if (!newCustId) return null;
          return { ...r, cust_id: newCustId };
        })
        .filter(Boolean) as Record<string, unknown>[];
      const r = await bulkInsert(supabase, "customer_addr", remapped);
      report.CUSTOMER_ADDR = { imported: r.imported, skipped: r.skipped + (rows.length - remapped.length) };
      totalImported += r.imported;
      if (report.CUSTOMER_ADDR.skipped > 0) writeFailures.push(`거래처 주소 이력 ${report.CUSTOMER_ADDR.skipped}건`);
    }

    // ──────────────────────────────────────────────────────
    // STEP 6: ACC_BOOK — strip identity, remap cust_id
    // ──────────────────────────────────────────────────────
    // 파일의 cust_id 는 서버의 cust_id 와 번호 체계가 다르다. 번호 ≤ 0 과 파일의 익명 거래처는
    // 공용 익명(anonCustId)에 잇는다. 그 밖에 새 번호를 찾지 못한 행(파일에 거래처가 없음 ·
    // 거래처 등록 실패)은 원본 번호를 쓰지 않고 익명으로 돌린 뒤, 어느 쪽인지 나눠서 알린다.
    let absentCustRows = 0;
    let failedCustRows = 0;
    const linkCustomer = (oldCustId: number): number => {
      if (!(oldCustId > 0) || anonymousFileCustIds.has(oldCustId)) return anonCustId;
      const mapped = custIdMap.get(oldCustId);
      if (mapped) return mapped;
      if (failedFileCustIds.has(oldCustId)) failedCustRows++;
      else absentCustRows++;
      return anonCustId;
    };

    const accBookIdMap = new Map<number, number>(); // old → new

    if (replaceOrgData && existingTables.has("ACC_BOOK")) {
      const rawRows = readSqliteTable(db, "ACC_BOOK");
      let imported = 0;
      let skipped = 0;

      for (const row of rawRows) {
        const oldAccBookId = row.acc_book_id as number;
        const oldCustId = row.cust_id as number;
        const insertRow: Record<string, unknown> = { ...row, org_id: numOrgId };
        delete insertRow.acc_book_id;
        insertRow.cust_id = linkCustomer(oldCustId);

        const { data, error } = await supabase
          .from("acc_book")
          .insert(insertRow)
          .select("acc_book_id")
          .single();

        if (error) {
          skipped++;
        } else {
          imported++;
          accBookIdMap.set(oldAccBookId, (data as { acc_book_id: number }).acc_book_id);
        }
      }

      report.ACC_BOOK = { imported, skipped };
      totalImported += imported;
      if (skipped > 0) writeFailures.push(`거래 ${skipped}건`);
    } else if (existingTables.has("ACC_BOOK")) {
      report.ACC_BOOK = { imported: 0, skipped: readSqliteTable(db, "ACC_BOOK").length, error: "기존 유지(overwrite 아님)" };
    }

    // ──────────────────────────────────────────────────────
    // STEP 7: ACC_BOOK_BAK — strip identity, remap cust_id + acc_book_id (overwrite 전용)
    // ──────────────────────────────────────────────────────
    if (replaceOrgData && existingTables.has("ACC_BOOK_BAK")) {
      const rawRows = readSqliteTable(db, "ACC_BOOK_BAK");
      const remapped = rawRows.map((r) => {
        const row: Record<string, unknown> = { ...r, org_id: numOrgId };
        delete row.bak_id;
        row.cust_id = linkCustomer(r.cust_id as number);
        // 파일의 acc_book_id 도 서버 번호가 아니다. 원 거래가 파일에 없으면(삭제 이력 등)
        // 파일의 번호를 그대로 두지 않고 0 으로 둔다(서버의 다른 거래를 가리키지 않게).
        row.acc_book_id = accBookIdMap.get(r.acc_book_id as number) ?? 0;
        return row;
      });
      const r = await bulkInsert(supabase, "acc_book_bak", remapped);
      report.ACC_BOOK_BAK = r;
      totalImported += r.imported;
      if (r.skipped > 0) writeFailures.push(`변경이력 ${r.skipped}건`);
    }

    if (absentCustRows > 0) {
      warnings.push(
        `거래 ${absentCustRows}건의 거래처를 파일에서 찾지 못해 '익명'으로 연결했습니다. ` +
        `복구 후 해당 거래의 거래처를 확인하세요.`,
      );
    }
    if (failedCustRows > 0) {
      warnings.push(
        `등록하지 못한 거래처를 쓰던 거래 ${failedCustRows}건을 '익명'으로 연결했습니다. ` +
        `복구 후 해당 거래의 거래처를 확인하세요.`,
      );
    }

    // ──────────────────────────────────────────────────────
    // STEP 8: ACCBOOKSEND — remap acc_book_id (overwrite 전용 — accBookIdMap 이 비면 무동작)
    // ──────────────────────────────────────────────────────
    if (replaceOrgData && existingTables.has("ACCBOOKSEND")) {
      const rows = readSqliteTable(db, "ACCBOOKSEND");
      const remapped = rows
        .map((r) => {
          const newId = accBookIdMap.get(r.acc_book_id as number);
          if (!newId) return null;
          return { ...r, acc_book_id: newId };
        })
        .filter(Boolean) as Record<string, unknown>[];
      const r = await bulkInsert(supabase, "accbooksend", remapped);
      report.ACCBOOKSEND = r;
      totalImported += r.imported;
      if (r.skipped > 0) writeFailures.push(`전송 이력 ${r.skipped}건`);
    }

    // ──────────────────────────────────────────────────────
    // STEP 9: ESTATE — strip identity, remap org_id (overwrite 전용 — identity strip 이라 중복 복제 방지)
    // ──────────────────────────────────────────────────────
    if (replaceOrgData && existingTables.has("ESTATE")) {
      const rows = readSqliteTable(db, "ESTATE", ["estate_id"]);
      const remapped = rows.map((r) => ({ ...r, org_id: numOrgId }));
      const r = await bulkInsert(supabase, "estate", remapped);
      report.ESTATE = r;
      totalImported += r.imported;
      if (r.skipped > 0) writeFailures.push(`재산 ${r.skipped}건`);
    } else if (existingTables.has("ESTATE")) {
      report.ESTATE = { imported: 0, skipped: readSqliteTable(db, "ESTATE").length, error: "기존 유지(overwrite 아님)" };
    }

    // ──────────────────────────────────────────────────────
    // STEP 10: OPINION — remap org_id, upsert
    // ──────────────────────────────────────────────────────
    if (existingTables.has("OPINION")) {
      const rows = readSqliteTable(db, "OPINION");
      const remapped = rows.map((r) => ({ ...r, org_id: numOrgId }));
      const r = await bulkUpsert(supabase, "opinion", remapped, "org_id");
      report.OPINION = r;
      totalImported += r.imported;
      if (r.skipped > 0) writeFailures.push(`의견 ${r.skipped}건`);
    }

    // ──────────────────────────────────────────────────────
    // 나머지 기관 종속 테이블 — 파일의 ORG_ID 를 믿지 않고 복구 대상 org 로 귀속한다.
    // (파일의 ORG_ID 는 PFund2 프로그램 번호라 서버의 org_id 와 번호 체계가 다르다.)
    // ──────────────────────────────────────────────────────
    // SUM_REPT: PK(sum_rept_id)는 서버가 매기는 일련번호라 파일의 번호를 쓰지 않는다.
    //   거래성 테이블처럼 overwrite 에서만 대상 org 분을 교체한다.
    if (existingTables.has("SUM_REPT")) {
      const rows = readSqliteTable(db, "SUM_REPT", ["sum_rept_id"]);
      if (replaceOrgData) {
        await supabase.from("sum_rept").delete().eq("org_id", numOrgId);
        const r = await bulkInsert(
          supabase,
          "sum_rept",
          rows.map((row) => ({ ...row, org_id: numOrgId })),
        );
        report.SUM_REPT = r;
        totalImported += r.imported;
        if (r.skipped > 0) writeFailures.push(`총괄보고 ${r.skipped}건`);
      } else {
        report.SUM_REPT = { imported: 0, skipped: rows.length, error: "기존 유지(overwrite 아님)" };
      }
    }
    // COL_ORGAN: 서버의 PK 는 자동 채번 id 이고 org_id 에는 고유 제약이 없다(scripts/002) —
    //   ON CONFLICT (org_id) upsert 가 성립하지 않는다. SUM_REPT 처럼 overwrite 에서만
    //   대상 org 분을 지우고 넣는다. 파일에 ID 칼럼이 있어도 쓰지 않는다.
    if (existingTables.has("COL_ORGAN")) {
      const rows = readSqliteTable(db, "COL_ORGAN", ["id"]);
      if (replaceOrgData) {
        await supabase.from("col_organ").delete().eq("org_id", numOrgId);
        const r = await bulkInsert(
          supabase,
          "col_organ",
          rows.map((row) => ({ ...row, org_id: numOrgId })),
        );
        report.COL_ORGAN = r;
        totalImported += r.imported;
        if (r.skipped > 0) writeFailures.push(`취합기관 ${r.skipped}건`);
      } else {
        report.COL_ORGAN = { imported: 0, skipped: rows.length, error: "기존 유지(overwrite 아님)" };
      }
    }
    // ALARM: PK (year, org_id, chk_yn) upsert — org_id 는 대상 org 로 고정한다.
    if (existingTables.has("ALARM")) {
      const rows = readSqliteTable(db, "ALARM").map((row) => ({ ...row, org_id: numOrgId }));
      if (rows.length > 0) {
        const r = await bulkUpsert(supabase, "alarm", rows, "year,org_id,chk_yn");
        report.ALARM = r;
        totalImported += r.imported;
        if (r.skipped > 0) writeFailures.push(`알림 ${r.skipped}건`);
      } else {
        report.ALARM = { imported: 0, skipped: 0 };
      }
    }

    db.close();

    // 지운 뒤에 들어가지 못한 행은 조용히 넘기지 않는다(복구는 원자적이지 않다 — 되돌릴 수 없다).
    if (organFailure) writeFailures.unshift(`기관정보(${organFailure})`);
    if (writeFailures.length > 0) {
      warnings.push(
        `일부 자료가 들어가지 않았습니다: ${writeFailures.join(", ")}. ` +
        (replaceOrgData
          ? `기존 자료는 이미 지워졌습니다. 복구 결과를 확인하고, 원인을 고친 뒤 다시 복구하세요.`
          : `복구 결과를 확인하세요.`),
      );
    }

    // ──────────────────────────────────────────────────────
    // STEP 11: import 완료 후 결산 자동 재계산 (OPINION 동기화)
    // 선관위 PFund2와 동일한 마이너스 수입 보정 규칙 적용.
    // ──────────────────────────────────────────────────────
    let settlement: { income: number; expense: number; balance: number; correctionsCount: number } | null = null;
    try {
      const { data: rows } = await supabase
        .from("acc_book")
        .select("acc_book_id, org_id, incm_sec_cd, acc_sec_cd, item_sec_cd, exp_sec_cd, acc_date, acc_amt")
        .eq("org_id", numOrgId);
      if (rows) {
        const result = computeBalances(rows.map((r) => ({
          acc_book_id: r.acc_book_id,
          org_id: r.org_id,
          incm_sec_cd: r.incm_sec_cd,
          acc_sec_cd: r.acc_sec_cd,
          item_sec_cd: r.item_sec_cd,
          exp_sec_cd: r.exp_sec_cd ?? 0,
          acc_date: r.acc_date,
          acc_amt: Number(r.acc_amt),
        })));
        settlement = {
          income: result.incomeTotal,
          expense: result.expenseTotal,
          balance: result.balance,
          correctionsCount: result.corrections.length,
        };

        await supabase.from("opinion").upsert(
          {
            org_id: numOrgId,
            in_amt: result.incomeTotal,
            cm_amt: result.expenseTotal,
            balance_amt: result.balance,
          },
          { onConflict: "org_id" },
        );
      }
    } catch (settleErr) {
      report.SETTLEMENT_SYNC = {
        imported: 0,
        skipped: 1,
        error: settleErr instanceof Error ? settleErr.message : "settlement sync failed",
      };
    }

    // 설계 §4.2 표준 응답 포맷
    return NextResponse.json({
      ok: true,
      summary: {
        totalImported,
        report,
        settlement,
        conflictPolicy,
      },
      warnings,
      errors: [],
    });
  } catch (err) {
    if (err instanceof ParityError) {
      return NextResponse.json(err.toResponse(), { status: err.httpStatus });
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: { code: "INTERNAL", message, details: undefined } },
      { status: 500 },
    );
  }
}
