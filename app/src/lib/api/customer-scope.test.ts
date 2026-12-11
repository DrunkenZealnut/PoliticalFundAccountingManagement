import { describe, it, expect } from "vitest";
import {
  collectCustIds,
  isCustomerLinkAllowed,
  isCustomerReadable,
  isSharedAnonymousCustomer,
  selectOrgScopedCustomers,
} from "./customer-scope";

const OWN = { cust_id: 100, org_id: 10, name: "우리거래처" };
const OWN_UNUSED = { cust_id: 101, org_id: 10, name: "우리-미사용" };
const OTHER = { cust_id: 200, org_id: 11, name: "남의거래처" };
const OTHER_LINKED = { cust_id: 201, org_id: 11, name: "남의-장부참조" };
const ANON = { cust_id: 1, org_id: null, name: "익명" };
const LEGACY = { cust_id: 300, org_id: null, name: "기관미지정" };
const OTHER_ANON_NAMED = { cust_id: 202, org_id: 11, name: "익명" };

describe("isSharedAnonymousCustomer", () => {
  it("org_id NULL ∧ name='익명' 만 공용 익명이다", () => {
    expect(isSharedAnonymousCustomer(ANON)).toBe(true);
    expect(isSharedAnonymousCustomer(LEGACY)).toBe(false);
    expect(isSharedAnonymousCustomer(OTHER_ANON_NAMED)).toBe(false); // 다른 기관이 만든 '익명'
  });
});

describe("collectCustIds", () => {
  it("여러 행 집합의 cust_id 를 모으고 누락·비숫자는 버린다", () => {
    const ids = collectCustIds(
      [{ cust_id: 100 }, { cust_id: "201" }, { cust_id: null }, {}],
      [{ cust_id: 100 }, { cust_id: "abc" }, { cust_id: -999 }],
    );
    expect([...ids].sort((a, b) => a - b)).toEqual([-999, 100, 201]);
  });
});

describe("selectOrgScopedCustomers (내보낼 거래처)", () => {
  const all = [OWN, OWN_UNUSED, OTHER, OTHER_LINKED, ANON, LEGACY];

  it("그 기관 거래처와 장부가 참조하는 거래처만 남긴다", () => {
    const picked = selectOrgScopedCustomers(all, 10, new Set([100, 201, 1]));
    expect(picked.map((c) => c.cust_id)).toEqual([100, 101, 201, 1]);
  });

  it("장부가 참조하지 않는 다른 기관·기관 미지정 거래처는 뺀다", () => {
    const picked = selectOrgScopedCustomers(all, 10, new Set<number>());
    expect(picked.map((c) => c.cust_id)).toEqual([100, 101]);
  });

  it("장부가 참조하는 거래처는 기관이 달라도 빠지지 않는다(FK 고아 방지)", () => {
    const refs = new Set([201, 300]);
    const picked = new Set(selectOrgScopedCustomers(all, 10, refs).map((c) => c.cust_id));
    for (const id of refs) expect(picked.has(id)).toBe(true);
  });
});

describe("isCustomerLinkAllowed (장부에 거래처 연결)", () => {
  it("그 기관 거래처·공용 익명은 허용", () => {
    expect(isCustomerLinkAllowed(OWN, 10, false)).toBe(true);
    expect(isCustomerLinkAllowed(ANON, 10, false)).toBe(true);
  });
  it("다른 기관·기관 미지정 거래처는 새로 연결할 수 없다", () => {
    expect(isCustomerLinkAllowed(OTHER, 10, false)).toBe(false);
    expect(isCustomerLinkAllowed(LEGACY, 10, false)).toBe(false);
    expect(isCustomerLinkAllowed(OTHER_ANON_NAMED, 10, false)).toBe(false);
  });
  it("그 기관 장부가 이미 참조하는 거래처는 유지한다", () => {
    expect(isCustomerLinkAllowed(OTHER_LINKED, 10, true)).toBe(true);
    expect(isCustomerLinkAllowed(LEGACY, 10, true)).toBe(true);
  });
});

describe("isCustomerReadable (장부에 연결된 거래처 상세)", () => {
  it("그 기관 거래처·기관 미지정은 보인다", () => {
    expect(isCustomerReadable(OWN, 10, new Set([10]))).toBe(true);
    expect(isCustomerReadable(ANON, 10, new Set([10]))).toBe(true);
    expect(isCustomerReadable(LEGACY, 10, new Set([10]))).toBe(true);
  });
  it("요청자가 소속되지 않은 기관의 거래처는 장부에 연결돼 있어도 가린다", () => {
    expect(isCustomerReadable(OTHER_LINKED, 10, new Set([10]))).toBe(false);
  });
  it("요청자가 그 기관에도 소속이면 보인다", () => {
    expect(isCustomerReadable(OTHER_LINKED, 10, new Set([10, 11]))).toBe(true);
  });
});
