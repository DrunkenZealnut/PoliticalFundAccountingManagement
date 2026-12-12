/**
 * 자료복구(import-sqlite) 사전 검사 — 기존 자료를 지우기 **전에** 확인한다.
 *
 * 복구는 전 기관 공용 코드표(codeset/codevalue/acc_rel)를 쓰지 않는다. 그래서 파일이 쓰는
 * 코드가 이 서버의 코드표에 없으면
 *  - 기관·거래처·재산 행은 FK(→ codevalue, scripts/001)로 거부된다: 거부된 거래처를 쓰던 거래는
 *    익명으로 바뀌고 재산은 빠진다.
 *  - 거래의 계정·과목 코드는 FK 가 없어 그대로 들어가지만, 코드표에 없는 코드라 화면·보고서가
 *    계정·과목을 알아보지 못한다.
 * 어느 쪽이든 "복구 완료"(200)인데 자료가 달라진다. 또 파일에서 익명으로 취급하는 거래처는 공용
 * 익명으로 이어지므로, 그 행에 연락처·주소 이력이 있으면 그 내용이 사라진다.
 * 이런 파일은 복구를 시작하지 않고(아무것도 지우지 않고) 원인을 알려 준다.
 */
import { SUPPORTER_SEC_CDS, CANDIDATE_SEC_CDS } from "@/lib/accounting/organ-pair";
import { ANONYMOUS_CUST_SEC_CD } from "@/app/api/acc-book/anonymous-customer";

type Row = Record<string, unknown>;

export interface CodeUsage {
  table: string;
  column: string;
  rows: number;
}
export interface MissingReferenceCode {
  cv_id: number;
  /** 파일의 CODEVALUE 에 적힌 이름(없으면 null) — 관리자가 어떤 코드인지 알아보는 용도. */
  cv_name: string | null;
  usedBy: CodeUsage[];
}
export interface AnonymousCustomerWithDetails {
  cust_id: number;
  /** 서버의 공용 익명에 없는(이으면 사라지는) 주소 이력 건수. */
  addrRows: number;
}
export interface RestoreBlockers {
  missingCodes: MissingReferenceCode[];
  anonymousCustomersWithDetails: AnonymousCustomerWithDetails[];
}

/**
 * ORGAN 행 가운데 기관 본 컬럼에 쓸 행(main)과 candidate_* 컬럼에 쓸 행(candidate)을 고른다.
 * 페어(후보자+후원회)면 후원회 행이 main. 분류는 organ-pair.ts 의 공유 상수를 쓴다.
 */
export function pickOrganRows(rows: Row[]): { mainRow: Row | null; candidateRow: Row | null } {
  let supporterRow: Row | null = null;
  let candidateRow: Row | null = null;
  for (const r of rows) {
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
  return { mainRow: supporterRow ?? rows[0] ?? null, candidateRow };
}

/**
 * 파일의 거래처 행이 공용 익명("거래처 없음")인가 — 번호 ≤ 0(PFund2 표준 익명 -999)이거나 이름이
 * 정확히 '익명'. 이런 행은 새 거래처로 만들지 않고 공용 익명(org_id NULL)에 잇는다. 파일의
 * 내용으로 공용 행을 만들거나 고치지 않는다.
 *
 * 파일의 CUSTOMER 에는 org_id 가 없어서 이름으로 가릴 수밖에 없다. 이름은 **있는 그대로** 비교한다
 * (공백을 다듬지 않는다): 거래처 화면은 입력한 이름을 그대로 저장하므로 '익명 '(끝 공백) 같은 이름은
 * 그 기관이 따로 만든 거래처다 — 그 기관의 거래처로 복구한다.
 */
export function isAnonymousFileCustomer(row: Row): boolean {
  const id = Number(row.cust_id);
  if (Number.isFinite(id) && id <= 0) return true;
  return row.name === "익명";
}

const PLACEHOLDER_REG_NUMS: ReadonlySet<string> = new Set(["", "9999"]);
const IDENTIFYING_COLS = ["job", "tel", "post", "addr", "addr_detail", "fax", "bigo"] as const;
/** 주소 이력 한 건의 내용. 번호(cust_id)·순번(cust_seq)은 서버마다 다를 수 있어 비교하지 않는다. */
const ADDR_HISTORY_COLS = ["reg_date", "tel", "post", "addr", "addr_detail"] as const;
const text = (v: unknown) => String(v ?? "").trim();
const addrHistoryKey = (row: Row) => JSON.stringify(ADDR_HISTORY_COLS.map((c) => text(row[c])));

/**
 * 익명으로 취급할 거래처 행을 공용 익명에 이으면 사라지는 내용이 있는가 — 이름(익명이 아닌 이름),
 * 연락처·주소·비고 같은 식별 정보, 주소 이력. 서버의 공용 익명 행이 같은 값을 이미 갖고 있으면
 * 사라지는 것이 아니다. (등록일·정렬순서는 보지 않는다: 실제 파일의 익명 행에도 있는 값이다.)
 * lostAddrRows: 그 행의 주소 이력 가운데 서버의 공용 익명에 없는 건수.
 */
export function anonymousCustomerHasDetails(
  row: Row,
  lostAddrRows: number,
  sharedAnonymous: Row | null = null,
): boolean {
  if (lostAddrRows > 0) return true;
  const name = text(row.name);
  if (name !== "" && name !== "익명") return true;
  const regNum = text(row.reg_num);
  if (!PLACEHOLDER_REG_NUMS.has(regNum) && regNum !== text(sharedAnonymous?.reg_num)) return true;
  return IDENTIFYING_COLS.some((c) => text(row[c]) !== "" && text(row[c]) !== text(sharedAnonymous?.[c]));
}

export interface RestoreSource {
  /** 파일의 ORGAN 행(전부). */
  organ: Row[];
  customer: Row[];
  customerAddr: Row[];
  accBook: Row[];
  estate: Row[];
  /** 파일의 CODEVALUE — 이름 표시용으로만 읽는다(서버에 쓰지 않는다). */
  codevalue: Row[];
}

/**
 * 이번 복구가 서버에 쓸 행들이 필요로 하는 참조 코드.
 *  - 기관정보(ORGAN)는 어떤 정책에서도 갱신한다 → main 행의 org_sec_cd.
 *  - 거래처·거래·재산은 전체 교체(overwrite)에서만 쓴다. 익명 행은 만들지 않으므로 제외.
 *    거래는 계정(acc_sec_cd)·과목(item_sec_cd)만 본다 — 둘 다 codevalue.cv_id 다. 0 이하는
 *    "없음" 표시라 제외한다(수입·지출 구분, 지출유형 같은 나머지 칼럼은 코드표 참조가 아니다).
 *  - 공용 익명이 아직 없으면 복구가 하나 만든다 → 그 구분코드.
 */
export function collectRequiredCodes(
  src: RestoreSource,
  opts: { replaceOrgData: boolean; sharedAnonymousExists: boolean },
): Map<number, CodeUsage[]> {
  const required = new Map<number, CodeUsage[]>();
  const add = (value: unknown, table: string, column: string, positiveOnly = false) => {
    if (value === null || value === undefined || value === "") return;
    const code = Number(value);
    if (!Number.isFinite(code)) return;
    if (positiveOnly && code <= 0) return;
    const list = required.get(code) ?? [];
    const hit = list.find((u) => u.table === table && u.column === column);
    if (hit) hit.rows++;
    else list.push({ table, column, rows: 1 });
    required.set(code, list);
  };

  const { mainRow } = pickOrganRows(src.organ);
  if (mainRow) add(mainRow.org_sec_cd, "ORGAN", "ORG_SEC_CD");

  if (opts.replaceOrgData) {
    for (const row of src.customer) {
      if (!isAnonymousFileCustomer(row)) add(row.cust_sec_cd, "CUSTOMER", "CUST_SEC_CD");
    }
    for (const row of src.accBook) {
      add(row.acc_sec_cd, "ACC_BOOK", "ACC_SEC_CD", true);
      add(row.item_sec_cd, "ACC_BOOK", "ITEM_SEC_CD", true);
    }
    for (const row of src.estate) add(row.estate_sec_cd, "ESTATE", "ESTATE_SEC_CD");
    if (!opts.sharedAnonymousExists) add(ANONYMOUS_CUST_SEC_CD, "CUSTOMER(공용 익명)", "CUST_SEC_CD");
  }
  return required;
}

/**
 * 전체 교체에서 공용 익명으로 이으면 내용이 사라질 익명 거래처 행.
 * 복구는 공용 익명과 그 주소 이력을 지우지 않는다(지우는 것은 대상 기관 소유 거래처뿐). 그래서
 * 파일의 익명 행에 실린 연락처·주소 이력이 서버의 공용 익명(sharedAnonymous·sharedAnonymousAddr)에
 * 이미 같은 내용으로 있으면 사라지는 것이 없다 — 실제로 다른 내용만 센다.
 */
export function findAnonymousCustomersWithDetails(
  src: RestoreSource,
  sharedAnonymous: Row | null = null,
  sharedAnonymousAddr: Row[] = [],
): AnonymousCustomerWithDetails[] {
  const onServer = new Set(sharedAnonymousAddr.map(addrHistoryKey));
  const lostAddrCount = new Map<number, number>();
  for (const a of src.customerAddr) {
    if (onServer.has(addrHistoryKey(a))) continue;
    const id = Number(a.cust_id);
    lostAddrCount.set(id, (lostAddrCount.get(id) ?? 0) + 1);
  }
  const out: AnonymousCustomerWithDetails[] = [];
  for (const row of src.customer) {
    if (!isAnonymousFileCustomer(row)) continue;
    const id = Number(row.cust_id);
    const addrRows = lostAddrCount.get(id) ?? 0;
    if (anonymousCustomerHasDetails(row, addrRows, sharedAnonymous)) out.push({ cust_id: id, addrRows });
  }
  return out;
}

/** 코드표 조회에 필요한 최소 쿼리 표면. */
export interface CodeLookupClient {
  from(table: "codevalue"): {
    select(cols: string): {
      in(
        col: "cv_id",
        values: number[],
      ): PromiseLike<{ data: Array<{ cv_id: number }> | null; error: { message: string } | null }>;
    };
  };
}

const LOOKUP_CHUNK = 200;

/** required 가운데 서버 코드표(codevalue)에 없는 코드. 조회가 실패하면 던진다(복구를 시작하지 않는다). */
export async function findMissingCodes(
  client: CodeLookupClient,
  required: ReadonlyMap<number, CodeUsage[]>,
  fileCodevalue: Row[],
): Promise<MissingReferenceCode[]> {
  const codes = [...required.keys()].sort((a, b) => a - b);
  const present = new Set<number>();
  for (let i = 0; i < codes.length; i += LOOKUP_CHUNK) {
    const { data, error } = await client
      .from("codevalue")
      .select("cv_id")
      .in("cv_id", codes.slice(i, i + LOOKUP_CHUNK));
    if (error) throw new Error(`코드표 조회 실패: ${error.message}`);
    for (const r of data ?? []) present.add(Number(r.cv_id));
  }
  const names = new Map<number, string>();
  for (const r of fileCodevalue) {
    const name = String(r.cv_name ?? "").trim();
    if (name) names.set(Number(r.cv_id), name);
  }
  return codes
    .filter((c) => !present.has(c))
    .map((c) => ({ cv_id: c, cv_name: names.get(c) ?? null, usedBy: required.get(c) ?? [] }));
}

/**
 * 복구를 시작해도 되는지 — 지우기 전에 한 번 부른다. 아무것도 쓰지 않는다.
 * sharedAnonymous: 서버의 공용 익명 행(없으면 null), sharedAnonymousAddr: 그 행의 주소 이력 —
 * 전체 교체에서만 의미가 있다.
 */
export async function checkRestoreBlockers(
  client: CodeLookupClient,
  src: RestoreSource,
  opts: { replaceOrgData: boolean; sharedAnonymous: Row | null; sharedAnonymousAddr?: Row[] },
): Promise<RestoreBlockers> {
  const required = collectRequiredCodes(src, {
    replaceOrgData: opts.replaceOrgData,
    sharedAnonymousExists: opts.sharedAnonymous !== null,
  });
  return {
    missingCodes: await findMissingCodes(client, required, src.codevalue),
    anonymousCustomersWithDetails: opts.replaceOrgData
      ? findAnonymousCustomersWithDetails(src, opts.sharedAnonymous, opts.sharedAnonymousAddr)
      : [],
  };
}

const USAGE_LABELS: Record<string, string> = {
  "ORGAN.ORG_SEC_CD": "기관정보",
  "CUSTOMER.CUST_SEC_CD": "거래처",
  "ACC_BOOK.ACC_SEC_CD": "거래(계정)",
  "ACC_BOOK.ITEM_SEC_CD": "거래(과목)",
  "ESTATE.ESTATE_SEC_CD": "재산",
  "CUSTOMER(공용 익명).CUST_SEC_CD": "공용 익명 거래처",
};

export function hasBlockers(b: RestoreBlockers): boolean {
  return b.missingCodes.length > 0 || b.anonymousCustomersWithDetails.length > 0;
}

/** 복구를 시작하지 못한 이유(사용자에게 그대로 보여 주는 문장들). */
export function describeBlockers(b: RestoreBlockers): string[] {
  const lines: string[] = [];
  if (b.missingCodes.length > 0) {
    const list = b.missingCodes
      .map((m) => {
        const uses = m.usedBy
          .map((u) => `${USAGE_LABELS[`${u.table}.${u.column}`] ?? u.table} ${u.rows}건`)
          .join(", ");
        return `${m.cv_id}${m.cv_name ? `(${m.cv_name})` : ""} — ${uses}`;
      })
      .join(" / ");
    lines.push(
      `백업 파일이 쓰는 코드가 이 서버의 코드표에 없습니다: ${list}. ` +
        `복구는 공용 코드표를 바꾸지 않습니다. 관리자가 코드표에 이 코드를 먼저 등록한 뒤 다시 복구하세요.`,
    );
  }
  if (b.anonymousCustomersWithDetails.length > 0) {
    const ids = b.anonymousCustomersWithDetails.map((a) => a.cust_id).join(", ");
    lines.push(
      `익명 거래처(이름이 '익명'이거나 번호가 0 이하)인데 이 서버의 공용 익명에는 없는 연락처·주소 ` +
        `같은 내용이 실린 행이 파일에 ${b.anonymousCustomersWithDetails.length}건 있습니다` +
        `(파일의 거래처 번호: ${ids}). 복구는 익명 거래처를 공용 익명으로 잇기 때문에 이 내용이 사라집니다. ` +
        `원본에서 해당 거래처의 이름을 바꾸거나 내용을 비운 뒤 다시 백업해 복구하세요.`,
    );
  }
  return lines;
}
