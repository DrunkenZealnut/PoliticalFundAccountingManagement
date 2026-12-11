import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, serviceKeyMissingResponse } from "@/lib/api/service-client";
import {
  requireOrgMembership,
  type MembershipQueryClient,
} from "@/lib/api/require-org-membership";
import initSqlJs from "sql.js";
import path from "path";
import { readFileSync } from "fs";
import {
  parseOrganImport,
  type ExportOrganRow,
  SUPPORTER_SEC_CDS,
  CANDIDATE_SEC_CDS,
} from "@/lib/accounting/organ-pair";
import { ParityError, ParityErrors } from "@/lib/accounting/parity-errors";
import { computeBalances } from "@/lib/accounting/settlement-calc";
import { parseConflictPolicy, type ConflictPolicy } from "@/lib/accounting/import-helpers";
import {
  resolveAnonymousCustId,
  type AnonymousCustomerClient,
} from "@/app/api/acc-book/anonymous-customer";
import {
  RestoreWriteError,
  deleteByIds,
  fetchAllIds,
  fetchCustIdsUsedByOtherOrgs,
  insertCollectingIds,
  insertStrict,
  isAnonymousPlaceholderCustomer,
  runUndo,
  type UndoStep,
} from "./staged-restore";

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

type ImportReport = Record<string, { imported: number; skipped: number; error?: string }>;

/**
 * 복구 실패 응답. 넣던 자료를 전부 되돌렸으면 "기존 자료 그대로"(파일 내용을 DB 가 거부한
 * 경우 422, 그 밖은 500), 되돌리지 못한 것이 있으면 500 + 확인이 필요하다고 알린다.
 */
function restoreFailedResponse(
  err: unknown,
  rollbackFailures: string[],
  ctx: { conflictPolicy: ConflictPolicy; warnings: string[] },
) {
  const reason = err instanceof Error ? err.message : String(err);
  const rolledBack = rollbackFailures.length === 0;
  const message = rolledBack
    ? `복구하지 못했습니다. 기존 자료는 그대로입니다. (${reason})`
    : `복구에 실패했고 넣던 자료 일부를 되돌리지 못했습니다. 자료를 확인하세요. (${reason})`;
  const rejected = err instanceof RestoreWriteError && err.rejectedByConstraint;
  return NextResponse.json(
    {
      ok: false,
      error: {
        code: rolledBack ? "RESTORE_ROLLED_BACK" : "RESTORE_INCOMPLETE",
        message,
        details: {
          table: err instanceof RestoreWriteError ? err.table : null,
          row: err instanceof RestoreWriteError ? err.fileRef : null,
          reason,
          rolledBack,
          rollbackFailures,
          conflictPolicy: ctx.conflictPolicy,
        },
      },
      warnings: ctx.warnings,
      errors: [message],
    },
    { status: rolledBack && rejected ? 422 : 500 },
  );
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
        warnings: organCandidates.conflictReason
          ? [`organ_parse_warning: ${organCandidates.conflictReason}`]
          : [],
        errors: [],
      });
    }

    const report: ImportReport = {};
    const warnings: string[] = [];
    let totalImported = 0;

    // ──────────────────────────────────────────────────────
    // conflictPolicy
    // - overwrite (기본): org 거래성 데이터(거래·거래처·재산·백업·총괄·취합기관)를 파일의 것으로 교체.
    // - skip/merge: 거래성 데이터는 기존 유지(import 건너뜀), 기관정보·의견·알림만 갱신.
    //   (공용 참조코드 CODESET/CODEVALUE/ACC_REL 은 어느 정책에서도 건드리지 않는다)
    //
    // ⚠️ BX4: CUSTOMER/ACC_BOOK/ESTATE 등은 identity PK 를 strip 하고 fresh insert 하므로
    //   PK 충돌이 원천적으로 없어(자연키 없음) skip/merge 여도 "중복 판정"이 불가능했다.
    //   → 과거엔 복구할 때마다 거래·거래처가 전량 복제됐다. 안전한 자연키가 없으므로
    //   skip/merge 는 거래성 테이블 import 자체를 건너뛰어 기존 자료를 보존한다.
    //   거래 자료를 새로 불러오려면 overwrite(전체 교체)를 쓴다.
    //
    // ⚠️ 교체는 "먼저 넣고, 전부 들어간 뒤에 이전 자료를 지운다"(staged-restore.ts).
    //   먼저 지우면 삽입이 하나라도 실패했을 때 장부가 비거나 일부만 남는다(증빙 연결도 함께 사라진다).
    //   쓰기 실패는 건너뛰지 않는다 — 넣던 것을 되돌리고 실패로 응답한다.
    // ──────────────────────────────────────────────────────
    const replaceOrgData = conflictPolicy === "overwrite";
    if (!replaceOrgData) {
      warnings.push(
        `conflictPolicy=${conflictPolicy}: 거래·거래처·재산·백업은 기존 자료를 유지합니다(import 안 함). ` +
        `기관정보·의견만 갱신됩니다. 거래 자료를 새로 불러오려면 '전체 교체(overwrite)'를 사용하세요.`,
      );
    }

    // 파일은 쓰기 전에 전부 읽어 둔다 — 이후 단계는 메모리의 행만 쓴다.
    const fileRows = (table: string, strip: string[] = []) =>
      existingTables.has(table) ? readSqliteTable(db, table, strip) : [];
    const src = {
      organ: fileRows("ORGAN"),
      customer: fileRows("CUSTOMER"),
      customerAddr: fileRows("CUSTOMER_ADDR"),
      accBook: fileRows("ACC_BOOK"),
      accBookBak: fileRows("ACC_BOOK_BAK"),
      accBookSend: fileRows("ACCBOOKSEND"),
      estate: fileRows("ESTATE", ["estate_id"]),
      opinion: fileRows("OPINION"),
      // SUM_REPT·COL_ORGAN 의 PK 는 서버가 매기는 일련번호라 파일의 번호를 쓰지 않는다.
      sumRept: fileRows("SUM_REPT", ["sum_rept_id"]),
      colOrgan: fileRows("COL_ORGAN", ["id"]),
      alarm: fileRows("ALARM"),
    };

    // 공용 참조 테이블(CODESET / CODEVALUE / ACC_REL)은 복구하지 않는다.
    // 이 셋은 org_id 가 없는 **전 기관 공용** 자료라 기관 단위 복구의 대상이 아니다.
    // 업로드 파일의 내용은 읽기만 하고(건수 보고) 서버의 코드표는 그대로 둔다.
    for (const sharedTable of SHARED_REFERENCE_TABLES) {
      if (!existingTables.has(sharedTable)) continue;
      report[sharedTable] = {
        imported: 0,
        skipped: readSqliteTable(db, sharedTable).length,
        error: "공용 참조코드는 복구 대상이 아님(기존 유지)",
      };
    }
    db.close();

    const undo: UndoStep[] = [];
    /** 새 자료는 다 들어갔는데 이전 자료를 지우다 실패한 단계 — 비어 있지 않으면 실패로 응답한다. */
    const cleanupFailures: string[] = [];

    try {
      // 그 기관의 기존 행 번호 — 쓰기 전에 전부 읽는다(교체가 끝난 뒤 이 번호만 지운다).
      const old = replaceOrgData
        ? {
            customer: await fetchAllIds(supabase, "customer", "cust_id", numOrgId),
            accBook: await fetchAllIds(supabase, "acc_book", "acc_book_id", numOrgId),
            accBookBak: await fetchAllIds(supabase, "acc_book_bak", "bak_id", numOrgId),
            estate: await fetchAllIds(supabase, "estate", "estate_id", numOrgId),
            sumRept: await fetchAllIds(supabase, "sum_rept", "sum_rept_id", numOrgId),
            colOrgan: await fetchAllIds(supabase, "col_organ", "id", numOrgId),
          }
        : null;

      // ──────────────────────────────────────────────────────
      // ORGAN — update existing org with data from SQLite
      // 페어(후보자+후원회)면 후원회 행은 organ 본 컬럼에, 후보자 행은 candidate_*에 매핑.
      // We don't create a new org; instead update the target org (numOrgId)
      // ──────────────────────────────────────────────────────
      if (src.organ.length > 0) {
        // 후보자 vs 후원회 분류 (SSOT: organ-pair.ts — 코드 누락 시 후원회가
        // 단일 org로 잘못 분류되어 ORG_ID·페어가 어긋나므로 공유 상수를 사용)
        let supporterRow: Record<string, unknown> | null = null;
        let candidateRow: Record<string, unknown> | null = null;

        for (const r of src.organ) {
          const secCd = Number(r.org_sec_cd ?? 0);
          if (SUPPORTER_SEC_CDS.has(secCd)) {
            supporterRow = r;
          } else if (CANDIDATE_SEC_CDS.has(secCd)) {
            candidateRow = r;
          } else if (!supporterRow) {
            // 페어가 아닌 단일 organ (정당 등) — 후원회 자리로 처리
            supporterRow = r;
          }
        }

        // 단일 organ뿐이면 그 행을 main organ에 update (기존 동작 유지)
        const mainRow = supporterRow ?? src.organ[0];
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

        const { data: organBefore, error: organReadErr } = await supabase
          .from("organ").select("*").eq("org_id", numOrgId).maybeSingle();
        if (organReadErr) throw new RestoreWriteError("ORGAN", organReadErr);

        const { error } = await supabase.from("organ").update(organUpdate).eq("org_id", numOrgId);
        if (error) throw new RestoreWriteError("ORGAN", error);
        if (organBefore) {
          // 되돌릴 때는 이번에 바꾼 컬럼만 이전 값으로 돌린다.
          const before = organBefore as Record<string, unknown>;
          const restore = Object.fromEntries(
            Object.keys(organUpdate).map((k) => [k, before[k] ?? null]),
          );
          undo.push({
            label: "organ",
            run: async () => {
              const { error: e } = await supabase.from("organ").update(restore).eq("org_id", numOrgId);
              if (e) throw new RestoreWriteError("ORGAN", e);
            },
          });
        }
        report.ORGAN = {
          imported: candidateRow ? 2 : 1,
          skipped: 0,
          ...(candidateRow ? { error: "후보자 정보를 candidate_* 컬럼에 저장" } : {}),
        };
        totalImported += candidateRow ? 2 : 1;
      }

      if (replaceOrgData) {
        // 이번 복구로 새로 생긴 행 번호 — 실패하면 이 번호만 지워 원래대로 돌린다.
        const fresh = {
          customer: [] as number[],
          accBook: [] as number[],
          accBookBak: [] as number[],
          estate: [] as number[],
          sumRept: [] as number[],
          colOrgan: [] as number[],
        };
        const withOrg = (rows: Record<string, unknown>[]) =>
          rows.map((r) => ({ ...r, org_id: numOrgId }));

        // 공용 익명 정본(org_id NULL ∧ name='익명') — acc-book API 와 같은 헬퍼.
        const anonCustId: number = await resolveAnonymousCustId(
          supabase as unknown as AnonymousCustomerClient,
        );

        // ──────────────────────────────────────────────────────
        // CUSTOMER — 파일의 번호(cust_id)는 버리고 새로 넣는다. old→new 매핑으로 장부를 잇는다.
        //   · 파일의 거래처는 전부 복구 대상 기관의 거래처가 된다(공용 행을 만들거나 고치지 않는다).
        //   · 예외는 "거래처 없음" 자리표시뿐: PFund2 표준 익명(번호 ≤ 0)과, 식별 정보·주소 이력이
        //     전혀 없는 '익명' 행은 새로 만들지 않고 공용 익명 정본에 잇는다. 이름이 '익명'이어도
        //     연락처·주소 이력이 있으면 기관의 거래처로 넣는다.
        // ──────────────────────────────────────────────────────
        const custIdMap = new Map<number, number>(); // old_cust_id → new_cust_id
        const custIdsWithAddr = new Set(src.customerAddr.map((r) => Number(r.cust_id)));
        let placeholderCustomers = 0;

        undo.push({
          label: "customer",
          run: () => deleteByIds(supabase, "customer", "cust_id", fresh.customer),
        });
        for (const row of src.customer) {
          const oldCustId = Number(row.cust_id);
          if (!(oldCustId > 0) || isAnonymousPlaceholderCustomer(row, custIdsWithAddr.has(oldCustId))) {
            custIdMap.set(oldCustId, anonCustId);
            placeholderCustomers++;
            continue;
          }
          const insertRow: Record<string, unknown> = { ...row, org_id: numOrgId };
          delete insertRow.cust_id; // strip identity column

          const { data, error } = await supabase
            .from("customer")
            .insert(insertRow)
            .select("cust_id")
            .single();
          if (error || !data) throw new RestoreWriteError("CUSTOMER", error, `CUST_ID=${oldCustId}`);

          const newCustId = Number((data as { cust_id: number }).cust_id);
          fresh.customer.push(newCustId);
          custIdMap.set(oldCustId, newCustId);
        }
        if (existingTables.has("CUSTOMER")) {
          report.CUSTOMER = {
            imported: fresh.customer.length,
            skipped: placeholderCustomers,
            ...(placeholderCustomers > 0
              ? { error: `익명 ${placeholderCustomers}건은 새로 만들지 않고 공용 익명으로 연결` }
              : {}),
          };
          totalImported += fresh.customer.length;
        }

        // ──────────────────────────────────────────────────────
        // CUSTOMER_ADDR — 새로 넣은 거래처의 주소 이력만(공용 익명에는 주소를 붙이지 않는다).
        // ──────────────────────────────────────────────────────
        const freshCustomers = new Set(fresh.customer);
        const addrRows = src.customerAddr.flatMap((r) => {
          const newCustId = custIdMap.get(Number(r.cust_id));
          return newCustId !== undefined && freshCustomers.has(newCustId)
            ? [{ ...r, cust_id: newCustId }]
            : [];
        });
        undo.push({
          label: "customer_addr",
          run: () => deleteByIds(supabase, "customer_addr", "cust_id", fresh.customer),
        });
        await insertStrict(supabase, "customer_addr", addrRows, "CUSTOMER_ADDR");
        if (existingTables.has("CUSTOMER_ADDR")) {
          report.CUSTOMER_ADDR = {
            imported: addrRows.length,
            skipped: src.customerAddr.length - addrRows.length,
          };
          totalImported += addrRows.length;
        }

        // ──────────────────────────────────────────────────────
        // ACC_BOOK — strip identity, remap cust_id
        // 파일의 cust_id 는 서버의 cust_id 와 번호 체계가 다르다. 파일의 CUSTOMER 에 없는 번호는
        // 원본 번호를 쓰지 않고 익명으로 돌린 뒤 건수를 알린다(번호 ≤ 0 은 원래 익명).
        // ──────────────────────────────────────────────────────
        let unmatchedCustRows = 0;
        const resolveCust = (raw: unknown): number => {
          const oldCustId = Number(raw);
          const mapped = custIdMap.get(oldCustId);
          if (mapped !== undefined) return mapped;
          if (oldCustId > 0) unmatchedCustRows++;
          return anonCustId;
        };

        const accBookIdMap = new Map<number, number>(); // old → new
        undo.push({
          label: "acc_book",
          run: () => deleteByIds(supabase, "acc_book", "acc_book_id", fresh.accBook),
        });
        for (const row of src.accBook) {
          const oldAccBookId = Number(row.acc_book_id);
          const insertRow: Record<string, unknown> = {
            ...row,
            org_id: numOrgId,
            cust_id: resolveCust(row.cust_id),
          };
          delete insertRow.acc_book_id;

          const { data, error } = await supabase
            .from("acc_book")
            .insert(insertRow)
            .select("acc_book_id")
            .single();
          if (error || !data) {
            throw new RestoreWriteError("ACC_BOOK", error, `ACC_BOOK_ID=${oldAccBookId}`);
          }

          const newAccBookId = Number((data as { acc_book_id: number }).acc_book_id);
          fresh.accBook.push(newAccBookId);
          accBookIdMap.set(oldAccBookId, newAccBookId);
        }
        if (existingTables.has("ACC_BOOK")) {
          report.ACC_BOOK = { imported: fresh.accBook.length, skipped: 0 };
          totalImported += fresh.accBook.length;
        }

        // ──────────────────────────────────────────────────────
        // ACC_BOOK_BAK — strip identity, remap cust_id + acc_book_id
        //   원 거래가 파일에 없는 이력(삭제된 거래)은 파일의 거래 번호를 서버 번호로 쓰지 않는다(0).
        // ──────────────────────────────────────────────────────
        const bakRows = src.accBookBak.map((r) => {
          const row: Record<string, unknown> = {
            ...r,
            org_id: numOrgId,
            cust_id: resolveCust(r.cust_id),
            acc_book_id: accBookIdMap.get(Number(r.acc_book_id)) ?? 0,
          };
          delete row.bak_id;
          return row;
        });
        undo.push({
          label: "acc_book_bak",
          run: () => deleteByIds(supabase, "acc_book_bak", "bak_id", fresh.accBookBak),
        });
        await insertCollectingIds(supabase, "acc_book_bak", bakRows, "bak_id", fresh.accBookBak, "ACC_BOOK_BAK");
        if (existingTables.has("ACC_BOOK_BAK")) {
          report.ACC_BOOK_BAK = { imported: bakRows.length, skipped: 0 };
          totalImported += bakRows.length;
        }

        if (unmatchedCustRows > 0) {
          warnings.push(
            `거래 ${unmatchedCustRows}건의 거래처를 파일에서 찾지 못해 '익명'으로 연결했습니다. ` +
            `복구 후 해당 거래의 거래처를 확인하세요.`,
          );
        }

        // ──────────────────────────────────────────────────────
        // ACCBOOKSEND — 파일의 거래에 딸린 전송 이력만(새 거래 번호로)
        // ──────────────────────────────────────────────────────
        const sendRows = src.accBookSend.flatMap((r) => {
          const newId = accBookIdMap.get(Number(r.acc_book_id));
          return newId !== undefined ? [{ ...r, acc_book_id: newId }] : [];
        });
        undo.push({
          label: "accbooksend",
          run: () => deleteByIds(supabase, "accbooksend", "acc_book_id", fresh.accBook),
        });
        await insertStrict(supabase, "accbooksend", sendRows, "ACCBOOKSEND");
        if (existingTables.has("ACCBOOKSEND")) {
          report.ACCBOOKSEND = {
            imported: sendRows.length,
            skipped: src.accBookSend.length - sendRows.length,
          };
          totalImported += sendRows.length;
        }

        // ──────────────────────────────────────────────────────
        // ESTATE · SUM_REPT · COL_ORGAN — 파일의 ORG_ID 를 믿지 않고 복구 대상 org 로 귀속한다.
        //   (파일의 ORG_ID 는 PFund2 프로그램 번호라 서버의 org_id 와 번호 체계가 다르다.)
        //   셋 다 PK 가 서버 일련번호라 자연키가 없다 → 거래처럼 "넣고 나서 이전 것 지우기"로 교체한다.
        //   COL_ORGAN 은 org_id 에 고유 제약이 없어(002) org_id 기준 upsert 가 성립하지 않는다.
        // ──────────────────────────────────────────────────────
        for (const [sqliteName, pgName, pk, rows, sink] of [
          ["ESTATE", "estate", "estate_id", src.estate, fresh.estate],
          ["SUM_REPT", "sum_rept", "sum_rept_id", src.sumRept, fresh.sumRept],
          ["COL_ORGAN", "col_organ", "id", src.colOrgan, fresh.colOrgan],
        ] as const) {
          undo.push({ label: pgName, run: () => deleteByIds(supabase, pgName, pk, sink) });
          await insertCollectingIds(supabase, pgName, withOrg(rows), pk, sink, sqliteName);
          if (existingTables.has(sqliteName)) {
            report[sqliteName] = { imported: rows.length, skipped: 0 };
            totalImported += rows.length;
          }
        }
      } else {
        for (const [sqliteName, rows] of [
          ["CUSTOMER", src.customer],
          ["ACC_BOOK", src.accBook],
          ["ESTATE", src.estate],
          ["SUM_REPT", src.sumRept],
          ["COL_ORGAN", src.colOrgan],
        ] as const) {
          if (!existingTables.has(sqliteName)) continue;
          report[sqliteName] = { imported: 0, skipped: rows.length, error: "기존 유지(overwrite 아님)" };
        }
      }

      // ──────────────────────────────────────────────────────
      // OPINION — PK 가 org_id(기관당 한 행). 전체 교체는 이전 행을 비우고 파일의 행을 넣고,
      //   그 밖의 정책은 파일의 컬럼만 덮는다. 파일에 여러 행이면 마지막 행이 남는다(종전과 같다).
      // ──────────────────────────────────────────────────────
      if (replaceOrgData || src.opinion.length > 0) {
        const { data: opinionBefore, error: opinionReadErr } = await supabase
          .from("opinion").select("*").eq("org_id", numOrgId).maybeSingle();
        if (opinionReadErr) throw new RestoreWriteError("OPINION", opinionReadErr);
        undo.push({
          label: "opinion",
          run: async () => {
            const { error: delErr } = await supabase.from("opinion").delete().eq("org_id", numOrgId);
            if (delErr) throw new RestoreWriteError("OPINION", delErr);
            if (!opinionBefore) return;
            const { error: insErr } = await supabase.from("opinion").insert(opinionBefore);
            if (insErr) throw new RestoreWriteError("OPINION", insErr);
          },
        });
        if (replaceOrgData) {
          const { error } = await supabase.from("opinion").delete().eq("org_id", numOrgId);
          if (error) throw new RestoreWriteError("OPINION", error);
        }
        if (src.opinion.length > 0) {
          const opinionRow = { ...src.opinion[src.opinion.length - 1], org_id: numOrgId };
          const { error } = await supabase.from("opinion").upsert(opinionRow, { onConflict: "org_id" });
          if (error) throw new RestoreWriteError("OPINION", error);
          report.OPINION = { imported: 1, skipped: src.opinion.length - 1 };
          totalImported += 1;
        }
      }

      // ──────────────────────────────────────────────────────
      // ALARM — PK (year, org_id, chk_yn). org_id 를 대상 기관으로 바꾸면 파일의 서로 다른 기관
      //   행이 같은 키가 될 수 있어(한 문장에서 같은 키 두 번은 DB 가 거부) 마지막 행으로 합친다.
      // ──────────────────────────────────────────────────────
      if (src.alarm.length > 0) {
        const byKey = new Map<string, Record<string, unknown>>();
        for (const r of src.alarm) {
          byKey.set(`${String(r.year)}|${String(r.chk_yn)}`, { ...r, org_id: numOrgId });
        }
        const alarmRows = [...byKey.values()];
        const { data: alarmBefore, error: alarmReadErr } = await supabase
          .from("alarm").select("*").eq("org_id", numOrgId);
        if (alarmReadErr) throw new RestoreWriteError("ALARM", alarmReadErr);
        undo.push({
          label: "alarm",
          run: async () => {
            const { error: delErr } = await supabase.from("alarm").delete().eq("org_id", numOrgId);
            if (delErr) throw new RestoreWriteError("ALARM", delErr);
            if (!alarmBefore || alarmBefore.length === 0) return;
            const { error: insErr } = await supabase.from("alarm").insert(alarmBefore);
            if (insErr) throw new RestoreWriteError("ALARM", insErr);
          },
        });
        const { error } = await supabase
          .from("alarm")
          .upsert(alarmRows, { onConflict: "year,org_id,chk_yn" });
        if (error) throw new RestoreWriteError("ALARM", error);
        report.ALARM = { imported: alarmRows.length, skipped: src.alarm.length - alarmRows.length };
        totalImported += alarmRows.length;
      } else if (existingTables.has("ALARM")) {
        report.ALARM = { imported: 0, skipped: 0 };
      }

      // ──────────────────────────────────────────────────────
      // 새 자료가 전부 들어갔다 → 이전 자료를 지운다(쓰기 전에 읽어 둔 번호만).
      //   아직 아무것도 지우지 않은 상태에서 실패하면 던져서 새로 넣은 것을 되돌린다(기존 자료 그대로).
      //   일부를 지운 뒤의 실패는 되돌릴 수 없으므로 나머지를 마저 지우고 실패로 알린다.
      // ──────────────────────────────────────────────────────
      if (old) {
        let cleanupStarted = false;
        const started = () => {
          cleanupStarted = true;
        };
        const cleanup = async (label: string, run: () => Promise<void>) => {
          try {
            await run();
          } catch (err) {
            if (!cleanupStarted) throw err;
            cleanupFailures.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
          }
        };

        await cleanup("acc_book", () =>
          deleteByIds(supabase, "acc_book", "acc_book_id", old.accBook, started));
        // accbooksend·customer_addr 는 org_id 컬럼이 없어 이전 거래·거래처 번호로 지운다.
        await cleanup("accbooksend", () =>
          deleteByIds(supabase, "accbooksend", "acc_book_id", old.accBook, started));
        await cleanup("acc_book_bak", () =>
          deleteByIds(supabase, "acc_book_bak", "bak_id", old.accBookBak, started));
        await cleanup("customer", async () => {
          // 다른 기관 장부가 쓰는 거래처는 지울 수 없다(FK) — 주소 이력과 함께 남기고 알린다.
          const usedElsewhere = await fetchCustIdsUsedByOtherOrgs(supabase, old.customer, numOrgId);
          const removable = old.customer.filter((id) => !usedElsewhere.has(id));
          await deleteByIds(supabase, "customer_addr", "cust_id", removable, started);
          await deleteByIds(supabase, "customer", "cust_id", removable, started);
          if (usedElsewhere.size > 0) {
            warnings.push(
              `이전 거래처 ${usedElsewhere.size}건은 다른 사용기관 장부가 쓰고 있어 지우지 않고 남겼습니다.`,
            );
          }
        });
        await cleanup("estate", () =>
          deleteByIds(supabase, "estate", "estate_id", old.estate, started));
        await cleanup("sum_rept", () =>
          deleteByIds(supabase, "sum_rept", "sum_rept_id", old.sumRept, started));
        await cleanup("col_organ", () =>
          deleteByIds(supabase, "col_organ", "id", old.colOrgan, started));
      }
    } catch (err) {
      const rollbackFailures = await runUndo(undo);
      return restoreFailedResponse(err, rollbackFailures, { conflictPolicy, warnings });
    }

    if (cleanupFailures.length > 0) {
      const message =
        "새 자료는 들어갔지만 이전 자료 일부를 지우지 못했습니다. 같은 자료가 겹쳐 보일 수 있으니 확인하세요.";
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "RESTORE_INCOMPLETE",
            message,
            details: { cleanupFailures, conflictPolicy },
          },
          summary: { totalImported, report, conflictPolicy },
          warnings,
          errors: [message, ...cleanupFailures],
        },
        { status: 500 },
      );
    }

    // ──────────────────────────────────────────────────────
    // import 완료 후 결산 자동 재계산 (OPINION 동기화)
    // 선관위 PFund2와 동일한 마이너스 수입 보정 규칙 적용.
    // 요약값 재계산이라 실패해도 복구 자체는 유효하다 — 경고로 알린다.
    // ──────────────────────────────────────────────────────
    let settlement: { income: number; expense: number; balance: number; correctionsCount: number } | null = null;
    try {
      const { data: rows, error: readErr } = await supabase
        .from("acc_book")
        .select("acc_book_id, org_id, incm_sec_cd, acc_sec_cd, item_sec_cd, exp_sec_cd, acc_date, acc_amt")
        .eq("org_id", numOrgId)
        .limit(100000);
      if (readErr) throw new Error(readErr.message);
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

        const { error: syncErr } = await supabase.from("opinion").upsert(
          {
            org_id: numOrgId,
            in_amt: result.incomeTotal,
            cm_amt: result.expenseTotal,
            balance_amt: result.balance,
          },
          { onConflict: "org_id" },
        );
        if (syncErr) throw new Error(syncErr.message);
      }
    } catch (settleErr) {
      const reason = settleErr instanceof Error ? settleErr.message : "settlement sync failed";
      report.SETTLEMENT_SYNC = { imported: 0, skipped: 1, error: reason };
      warnings.push(`결산 요약을 다시 계산하지 못했습니다(${reason}). 결산 화면에서 다시 계산하세요.`);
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
