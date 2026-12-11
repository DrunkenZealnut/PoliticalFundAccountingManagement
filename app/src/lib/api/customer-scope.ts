/**
 * 거래처(customer)의 기관 범위 규칙 — 순수 함수 SSOT.
 *
 * customer 는 org_id 로 기관에 귀속된다(011). 예외는 두 가지다.
 *  - 공용 익명: org_id NULL ∧ name='익명' — 모든 기관이 쓴다.
 *  - 기관 미지정(org_id NULL) 옛 자료·타 기관 거래처: 장부가 이미 참조하는 것만 유지한다.
 *
 * 서버 API 는 service_role 로 RLS 를 우회하므로, 장부의 cust_id 를 따라 거래처를 읽거나
 * 내보낼 때 이 규칙으로 범위를 직접 좁혀야 한다.
 */

export interface CustomerScopeRow {
  cust_id?: unknown;
  org_id?: unknown;
  name?: unknown;
}

const ANONYMOUS_NAME = "익명";

function toId(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 공용 익명 거래처(org_id NULL ∧ name='익명')인지. */
export function isSharedAnonymousCustomer(c: CustomerScopeRow): boolean {
  return toId(c.org_id) === null && c.name === ANONYMOUS_NAME;
}

/** 행 집합들이 참조하는 cust_id 모음(누락·비숫자는 제외). */
export function collectCustIds(...rowSets: ReadonlyArray<Record<string, unknown>>[]): Set<number> {
  const ids = new Set<number>();
  for (const rows of rowSets) {
    for (const r of rows) {
      const id = toId(r.cust_id);
      if (id !== null) ids.add(id);
    }
  }
  return ids;
}

/**
 * 내보낼 거래처 선정: 그 기관 거래처 ∪ 장부가 참조하는 거래처.
 * 그 밖의(다른 기관) 거래처는 제외한다. 입력 순서를 유지한다.
 */
export function selectOrgScopedCustomers<T extends CustomerScopeRow>(
  customers: readonly T[],
  orgId: number,
  referencedCustIds: ReadonlySet<number>,
): T[] {
  return customers.filter((c) => {
    if (toId(c.org_id) === orgId) return true;
    const id = toId(c.cust_id);
    return id !== null && referencedCustIds.has(id);
  });
}

/**
 * 장부 행에 이 거래처를 연결해도 되는지(쓰기 가드).
 * 허용: 그 기관 거래처 · 공용 익명 · 그 기관 장부가 이미 참조하는 거래처.
 */
export function isCustomerLinkAllowed(
  customer: CustomerScopeRow,
  orgId: number,
  alreadyLinked: boolean,
): boolean {
  if (toId(customer.org_id) === orgId) return true;
  if (isSharedAnonymousCustomer(customer)) return true;
  return alreadyLinked;
}

/**
 * 장부에 연결된 거래처의 상세를 이 요청자에게 보여도 되는지(읽기 가드).
 * 허용: 그 기관 거래처 · 기관 미지정(공용 익명 포함) · 요청자가 소속된 다른 기관의 거래처.
 * 요청자가 소속되지 않은 기관의 거래처는 장부에 연결돼 있어도 가린다.
 */
export function isCustomerReadable(
  customer: CustomerScopeRow,
  orgId: number,
  memberOrgIds: ReadonlySet<number>,
): boolean {
  const custOrg = toId(customer.org_id);
  if (custOrg === null) return true;
  return custOrg === orgId || memberOrgIds.has(custOrg);
}
