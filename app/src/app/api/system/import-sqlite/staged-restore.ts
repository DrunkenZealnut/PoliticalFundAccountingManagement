/**
 * 자료복구(import-sqlite)의 "먼저 넣고, 다 들어간 뒤에 이전 자료를 지운다" 헬퍼.
 *
 * PostgREST 로는 여러 문장을 한 트랜잭션으로 묶을 수 없다. 그래서 순서를 바꿔 원자성에 가깝게 만든다:
 *   1) 쓰기 전에 그 기관의 기존 행 번호를 전부 읽어 둔다(`fetchAllIds`).
 *   2) 새 자료를 넣으면서 새로 생긴 번호를 모은다(`insertCollectingIds` 등).
 *   3) 하나라도 실패하면 모아 둔 새 번호만 지워 원래대로 돌린다(`runUndo`) — 기존 자료는 손대지 않았다.
 *   4) 전부 들어간 뒤에야 1)의 기존 번호를 지운다.
 * 쓰기 실패는 삼키지 않고 `RestoreWriteError` 로 던진다(어느 테이블에서 왜 실패했는지 담는다).
 */
import type { ServiceClient } from "@/lib/api/service-client";

export interface DbErrorLike {
  message?: string | null;
  code?: string | null;
  details?: string | null;
}

/** DB 오류를 한 줄로 — 메시지 + 상세(어느 키가 걸렸는지) + SQLSTATE. */
export function describeDbError(error: DbErrorLike | null | undefined): string {
  const parts = [error?.message, error?.details].filter(
    (p): p is string => typeof p === "string" && p.trim() !== "",
  );
  const text = parts.join(" — ") || "알 수 없는 오류";
  return error?.code ? `${text} [${error.code}]` : text;
}

/** 복구 중 쓰기 실패. table 은 사용자가 보는 이름(파일의 테이블명), fileRef 는 파일에서의 행 식별자. */
export class RestoreWriteError extends Error {
  readonly table: string;
  readonly reason: string;
  readonly dbCode: string | null;
  readonly fileRef: string | null;

  constructor(table: string, error: DbErrorLike | null | undefined, fileRef?: string) {
    const reason = describeDbError(error);
    super(`${table}${fileRef ? `(${fileRef})` : ""}: ${reason}`);
    this.name = "RestoreWriteError";
    this.table = table;
    this.reason = reason;
    this.dbCode = error?.code ?? null;
    this.fileRef = fileRef ?? null;
  }

  /** 파일의 내용을 DB 가 거부한 경우(무결성·자료 형식) — 서버 장애와 구분한다. */
  get rejectedByConstraint(): boolean {
    return this.dbCode !== null && /^(22|23)/.test(this.dbCode);
  }
}

const PAGE = 1000;
const INSERT_CHUNK = 100;
const ID_CHUNK = 300;

type IdRow = Record<string, unknown>;

/**
 * 그 기관 행의 PK 를 전부 읽는다. 서버의 행 한도(max-rows)에 잘리지 않도록 PK 순서로
 * 이어 읽는다(빈 페이지가 나올 때까지) — 덜 읽으면 이전 자료가 지워지지 않고 남는다.
 */
export async function fetchAllIds(
  client: ServiceClient,
  table: string,
  pk: string,
  orgId: number,
): Promise<number[]> {
  const ids: number[] = [];
  let last: number | null = null;
  for (;;) {
    let query = client.from(table).select(pk).eq("org_id", orgId);
    if (last !== null) query = query.gt(pk, last);
    const { data, error } = await query.order(pk, { ascending: true }).limit(PAGE);
    if (error) throw new RestoreWriteError(table, error);
    const page = ((data ?? []) as unknown as IdRow[]).map((r) => Number(r[pk]));
    if (page.length === 0) return ids;
    ids.push(...page);
    last = page[page.length - 1];
  }
}

/**
 * 행을 넣고 새 PK 를 sink 에 모은다. 중간 청크에서 실패해도 그때까지 들어간 번호는
 * sink 에 남아 되돌릴 수 있다. 실패하면 던진다(행 단위 재시도로 부분 성공을 만들지 않는다).
 */
export async function insertCollectingIds(
  client: ServiceClient,
  table: string,
  rows: Record<string, unknown>[],
  pk: string,
  sink: number[],
  label: string,
): Promise<number> {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { data, error } = await client
      .from(table)
      .insert(rows.slice(i, i + INSERT_CHUNK))
      .select(pk);
    if (error) throw new RestoreWriteError(label, error);
    for (const r of (data ?? []) as unknown as IdRow[]) sink.push(Number(r[pk]));
  }
  return rows.length;
}

/** PK 를 돌려받지 않는 삽입 — 부모의 새 번호로 되돌릴 수 있는 테이블(주소 이력·전송 이력)용. */
export async function insertStrict(
  client: ServiceClient,
  table: string,
  rows: Record<string, unknown>[],
  label: string,
): Promise<number> {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { error } = await client.from(table).insert(rows.slice(i, i + INSERT_CHUNK));
    if (error) throw new RestoreWriteError(label, error);
  }
  return rows.length;
}

/** 번호 목록으로 지운다(URL 길이 제한을 피하려 청크). 청크가 지워질 때마다 onChunkDeleted 를 부른다. */
export async function deleteByIds(
  client: ServiceClient,
  table: string,
  col: string,
  ids: readonly number[],
  onChunkDeleted?: () => void,
): Promise<void> {
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { error } = await client
      .from(table)
      .delete()
      .in(col, ids.slice(i, i + ID_CHUNK));
    if (error) throw new RestoreWriteError(table, error);
    onChunkDeleted?.();
  }
}

/**
 * custIds 가운데 **다른 기관 장부**가 참조하는 거래처 번호. 이런 거래처는 지우면 안 된다
 * (acc_book.cust_id FK — 지우려 하면 문장 전체가 거부된다).
 */
export async function fetchCustIdsUsedByOtherOrgs(
  client: ServiceClient,
  custIds: readonly number[],
  orgId: number,
): Promise<Set<number>> {
  const used = new Set<number>();
  for (let i = 0; i < custIds.length; i += ID_CHUNK) {
    const chunk = custIds.slice(i, i + ID_CHUNK);
    let last: number | null = null;
    for (;;) {
      let query = client
        .from("acc_book")
        .select("acc_book_id, cust_id")
        .in("cust_id", chunk)
        .neq("org_id", orgId);
      if (last !== null) query = query.gt("acc_book_id", last);
      const { data, error } = await query.order("acc_book_id", { ascending: true }).limit(PAGE);
      if (error) throw new RestoreWriteError("acc_book", error);
      const page = (data ?? []) as unknown as IdRow[];
      if (page.length === 0) break;
      for (const r of page) used.add(Number(r.cust_id));
      last = Number(page[page.length - 1].acc_book_id);
    }
  }
  return used;
}

export interface UndoStep {
  label: string;
  run: () => Promise<void>;
}

/** 등록의 역순으로 되돌린다. 되돌리지 못한 단계의 설명을 돌려준다(비어 있으면 전부 원래대로). */
export async function runUndo(steps: readonly UndoStep[]): Promise<string[]> {
  const failures: string[] = [];
  for (const step of [...steps].reverse()) {
    try {
      await step.run();
    } catch (err) {
      failures.push(`${step.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return failures;
}

const PLACEHOLDER_REG_NUMS: ReadonlySet<string> = new Set(["", "9999"]);
const IDENTIFYING_COLS = ["job", "tel", "post", "addr", "addr_detail", "fax", "bigo"] as const;

/**
 * 파일의 거래처 행이 "거래처 없음" 자리표시(익명 정본)와 구별되지 않는가.
 *
 * 파일(PFund2 CUSTOMER)에는 기관 컬럼이 없어 공용 익명과 기관이 따로 둔 '익명' 거래처를
 * 가릴 수 없다. 이름만으로 공용 익명에 붙이면 기관이 관리하던 거래처(연락처·주소 이력)가
 * 사라지므로, 식별 정보가 하나도 없고 주소 이력도 없을 때만 자리표시로 본다. 그 밖의
 * '익명'은 다른 거래처와 똑같이 복구 대상 기관의 거래처로 넣는다.
 */
export function isAnonymousPlaceholderCustomer(
  row: Record<string, unknown>,
  hasAddrHistory: boolean,
): boolean {
  if (row.name !== "익명" || hasAddrHistory) return false;
  if (!PLACEHOLDER_REG_NUMS.has(String(row.reg_num ?? "").trim())) return false;
  return IDENTIFYING_COLS.every((c) => String(row[c] ?? "").trim() === "");
}
