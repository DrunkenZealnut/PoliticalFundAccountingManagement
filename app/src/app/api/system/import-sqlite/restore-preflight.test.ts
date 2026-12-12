import { describe, it, expect } from "vitest";
import {
  anonymousCustomerHasDetails,
  checkRestoreBlockers,
  collectRequiredCodes,
  describeBlockers,
  findAnonymousCustomersWithDetails,
  findMissingCodes,
  hasBlockers,
  isAnonymousFileCustomer,
  pickOrganRows,
  type CodeLookupClient,
  type RestoreSource,
} from "./restore-preflight";

const src = (over: Partial<RestoreSource> = {}): RestoreSource => ({
  organ: [],
  customer: [],
  customerAddr: [],
  accBook: [],
  estate: [],
  codevalue: [],
  ...over,
});

/** 서버 코드표에 present 만 있는 것처럼 답하는 조회 대역. 받은 조회 묶음을 기록한다. */
function lookup(present: number[], calls: number[][] = []): CodeLookupClient {
  return {
    from: () => ({
      select: () => ({
        in: async (_col, values) => {
          calls.push(values);
          return { data: values.filter((v) => present.includes(v)).map((cv_id) => ({ cv_id })), error: null };
        },
      }),
    }),
  };
}

describe("pickOrganRows", () => {
  it("후보자+후원회 페어면 후원회 행이 main, 후보자 행이 candidate", () => {
    const supporter = { org_id: 2, org_sec_cd: 91 };
    const candidate = { org_id: 1, org_sec_cd: 90 };
    expect(pickOrganRows([candidate, supporter])).toEqual({ mainRow: supporter, candidateRow: candidate });
  });

  it("페어가 아닌 단일 기관은 그 행이 main", () => {
    const party = { org_id: 1, org_sec_cd: 50 };
    expect(pickOrganRows([party])).toEqual({ mainRow: party, candidateRow: null });
  });

  it("후보자 행만 있으면 그 행이 main 이자 candidate", () => {
    const candidate = { org_id: 1, org_sec_cd: 90 };
    expect(pickOrganRows([candidate])).toEqual({ mainRow: candidate, candidateRow: candidate });
  });

  it("행이 없으면 main 도 없다", () => {
    expect(pickOrganRows([])).toEqual({ mainRow: null, candidateRow: null });
  });
});

describe("isAnonymousFileCustomer", () => {
  it.each([
    [{ cust_id: -999, name: "익명" }, true],
    [{ cust_id: 0, name: "아무개" }, true], // 번호 0 이하는 거래처 없음
    [{ cust_id: 7, name: "익명" }, true],
    // 이름은 있는 그대로 비교한다 — 공백이 붙은 이름은 그 기관이 따로 만든 거래처다.
    [{ cust_id: 7, name: "익명 " }, false],
    [{ cust_id: 7, name: " 익명" }, false],
    [{ cust_id: 7, name: "익명상사" }, false],
    [{ cust_id: 7, name: "홍길동" }, false],
    [{ cust_id: 7, name: null }, false],
  ])("%o → %s", (row, expected) => {
    expect(isAnonymousFileCustomer(row)).toBe(expected);
  });
});

describe("anonymousCustomerHasDetails", () => {
  it("실제 파일의 익명 행(등록일만 있음)은 사라질 내용이 없다", () => {
    expect(anonymousCustomerHasDetails({ cust_id: -999, name: "익명", reg_num: null, reg_date: "20151103" }, 0)).toBe(false);
    expect(anonymousCustomerHasDetails({ cust_id: 7, name: "익명", reg_num: "9999", cust_order: 1 }, 0)).toBe(false);
  });

  it.each([
    ["연락처", { tel: "02-000-0000" }],
    ["주소", { addr: "어느 길 1" }],
    ["비고", { bigo: "메모" }],
    ["등록번호", { reg_num: "900101" }],
  ])("%s 가 있으면 사라질 내용이 있다", (_label, extra) => {
    expect(anonymousCustomerHasDetails({ cust_id: 7, name: "익명", ...extra }, 0)).toBe(true);
  });

  it("서버의 공용 익명에 없는 주소 이력이 있으면 사라질 내용이 있다", () => {
    expect(anonymousCustomerHasDetails({ cust_id: 7, name: "익명" }, 2)).toBe(true);
  });

  it("번호가 0 이하인데 이름이 익명이 아니면 그 이름이 사라진다", () => {
    expect(anonymousCustomerHasDetails({ cust_id: 0, name: "아무개" }, 0)).toBe(true);
  });

  it("서버의 공용 익명이 같은 값을 이미 갖고 있으면 사라지는 것이 아니다", () => {
    const row = { cust_id: 7, name: "익명", tel: "02-000-0000", reg_num: "1111" };
    expect(anonymousCustomerHasDetails(row, 0, { tel: "02-000-0000", reg_num: "1111" })).toBe(false);
    expect(anonymousCustomerHasDetails(row, 0, { tel: "02-999-9999", reg_num: "1111" })).toBe(true);
  });
});

describe("collectRequiredCodes", () => {
  const source = src({
    organ: [{ org_id: 1, org_sec_cd: 90 }, { org_id: 2, org_sec_cd: 91 }],
    customer: [
      { cust_id: -999, cust_sec_cd: 63, name: "익명" },
      { cust_id: 5, cust_sec_cd: 777, name: "거래처1" },
      { cust_id: 6, cust_sec_cd: 777, name: "거래처2" },
      { cust_id: 7, cust_sec_cd: 555, name: "익명" },
    ],
    accBook: [
      { incm_sec_cd: 1, acc_sec_cd: 85, item_sec_cd: 86, exp_sec_cd: -1, exp_type_cd: 118 },
      { incm_sec_cd: 2, acc_sec_cd: 85, item_sec_cd: 87, exp_sec_cd: 0, exp_type_cd: -1 },
      { incm_sec_cd: 2, acc_sec_cd: 0, item_sec_cd: -1 }, // 0 이하는 "없음" 표시
    ],
    estate: [{ estate_sec_cd: 778 }, { estate_sec_cd: null }],
  });

  it("전체 교체: 기관 main 행·만들 거래처·거래의 계정과 과목·재산의 코드를 쓰는 건수와 함께 모은다", () => {
    const required = collectRequiredCodes(source, { replaceOrgData: true, sharedAnonymousExists: true });

    expect([...required.keys()].sort((a, b) => a - b)).toEqual([85, 86, 87, 91, 777, 778]);
    expect(required.get(91)).toEqual([{ table: "ORGAN", column: "ORG_SEC_CD", rows: 1 }]);
    expect(required.get(777)).toEqual([{ table: "CUSTOMER", column: "CUST_SEC_CD", rows: 2 }]);
    expect(required.get(85)).toEqual([{ table: "ACC_BOOK", column: "ACC_SEC_CD", rows: 2 }]);
    expect(required.get(86)).toEqual([{ table: "ACC_BOOK", column: "ITEM_SEC_CD", rows: 1 }]);
    expect(required.get(778)).toEqual([{ table: "ESTATE", column: "ESTATE_SEC_CD", rows: 1 }]);
    // 익명 행(63·555)은 만들지 않으므로 필요 코드가 아니다. candidate 행의 90 도 쓰지 않는다.
    // 거래의 수입·지출 구분(1·2)·지출유형(118) 같은 칼럼은 코드표 참조로 보지 않는다.
  });

  it("같은 코드를 계정과 과목이 함께 쓰면 쓰는 곳을 나눠 적는다", () => {
    const required = collectRequiredCodes(
      src({ accBook: [{ acc_sec_cd: 1, item_sec_cd: 1 }, { acc_sec_cd: 1, item_sec_cd: 94 }] }),
      { replaceOrgData: true, sharedAnonymousExists: true },
    );
    expect(required.get(1)).toEqual([
      { table: "ACC_BOOK", column: "ACC_SEC_CD", rows: 2 },
      { table: "ACC_BOOK", column: "ITEM_SEC_CD", rows: 1 },
    ]);
  });

  it("공용 익명이 없으면 새로 만들 익명의 구분코드도 필요하다", () => {
    const required = collectRequiredCodes(source, { replaceOrgData: true, sharedAnonymousExists: false });
    expect(required.get(63)).toEqual([{ table: "CUSTOMER(공용 익명)", column: "CUST_SEC_CD", rows: 1 }]);
  });

  it("거래 유지(skip·merge): 기관정보만 쓰므로 기관 코드만 필요하다", () => {
    const required = collectRequiredCodes(source, { replaceOrgData: false, sharedAnonymousExists: false });
    expect([...required.keys()]).toEqual([91]);
  });
});

describe("findMissingCodes", () => {
  it("서버에 없는 코드만, 파일의 코드 이름과 쓰는 곳을 붙여 돌려준다", async () => {
    const required = new Map([
      [778, [{ table: "ESTATE", column: "ESTATE_SEC_CD", rows: 3 }]],
      [63, [{ table: "CUSTOMER", column: "CUST_SEC_CD", rows: 1 }]],
      [777, [{ table: "CUSTOMER", column: "CUST_SEC_CD", rows: 2 }]],
    ]);
    const missing = await findMissingCodes(lookup([63]), required, [
      { cv_id: 777, cv_name: "이전 거래처 구분" },
      { cv_id: 63, cv_name: "거래처구분" },
    ]);

    expect(missing).toEqual([
      { cv_id: 777, cv_name: "이전 거래처 구분", usedBy: [{ table: "CUSTOMER", column: "CUST_SEC_CD", rows: 2 }] },
      { cv_id: 778, cv_name: null, usedBy: [{ table: "ESTATE", column: "ESTATE_SEC_CD", rows: 3 }] },
    ]);
  });

  it("코드가 많으면 나눠서 조회한다", async () => {
    const required = new Map(Array.from({ length: 450 }, (_, i) => [i + 1, []] as [number, never[]]));
    const calls: number[][] = [];
    const missing = await findMissingCodes(lookup([], calls), required, []);

    expect(calls.map((c) => c.length)).toEqual([200, 200, 50]);
    expect(missing).toHaveLength(450);
  });

  it("필요한 코드가 없으면 조회하지 않는다", async () => {
    const calls: number[][] = [];
    expect(await findMissingCodes(lookup([], calls), new Map(), [])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("코드표 조회가 실패하면 던진다 — 확인하지 못한 채 복구를 시작하지 않는다", async () => {
    const failing: CodeLookupClient = {
      from: () => ({ select: () => ({ in: async () => ({ data: null, error: { message: "timeout" } }) }) }),
    };
    await expect(findMissingCodes(failing, new Map([[1, []]]), [])).rejects.toThrow("코드표 조회 실패: timeout");
  });
});

describe("findAnonymousCustomersWithDetails", () => {
  it("내용이 있는 익명 행만, 개인정보 없이 번호와 주소 이력 건수로 돌려준다", () => {
    const found = findAnonymousCustomersWithDetails(
      src({
        customer: [
          { cust_id: -999, name: "익명" },
          { cust_id: 7, name: "익명", tel: "02-000-0000" },
          { cust_id: 8, name: "익명" },
          { cust_id: 9, name: "홍길동", tel: "02-111-1111" },
          { cust_id: 10, name: "익명 ", tel: "02-222-2222" }, // 기관이 따로 만든 거래처 — 익명이 아니다
        ],
        customerAddr: [
          { cust_id: 8, cust_seq: 1, addr: "어느 길 1" },
          { cust_id: 8, cust_seq: 2, addr: "어느 길 2" },
          { cust_id: 9, cust_seq: 1, addr: "다른 길" },
          { cust_id: 10, cust_seq: 1, addr: "또 다른 길" },
        ],
      }),
    );
    expect(found).toEqual([{ cust_id: 7, addrRows: 0 }, { cust_id: 8, addrRows: 2 }]);
  });

  const withHistory = src({
    customer: [{ cust_id: 1, name: "익명", reg_num: "9999" }],
    customerAddr: [
      { cust_id: 1, cust_seq: 1, reg_date: "20260101", addr: "어느 길 1", tel: null },
      { cust_id: 1, cust_seq: 2, reg_date: "20260301", addr: "어느 길 2", tel: "02-000-0000" },
    ],
  });

  it("서버의 공용 익명에 같은 주소 이력이 이미 있으면 사라지는 것이 없다 — 막지 않는다", () => {
    const onServer = [
      // 서버의 번호·순번은 파일과 달라도 된다(내용을 본다). 빈 값은 null 이든 "" 이든 같다.
      { cust_id: 55, cust_seq: 4, reg_date: "20260301", addr: "어느 길 2", tel: "02-000-0000" },
      { cust_id: 55, cust_seq: 3, reg_date: "20260101", addr: "어느 길 1", tel: "", post: null },
      { cust_id: 55, cust_seq: 5, reg_date: "20260501", addr: "서버에만 있는 주소" },
    ];
    expect(findAnonymousCustomersWithDetails(withHistory, { cust_id: 55 }, onServer)).toEqual([]);
  });

  it("주소 이력이 실제로 다르면 다른 건수만큼 막는다", () => {
    const onServer = [
      { cust_id: 55, cust_seq: 1, reg_date: "20260101", addr: "어느 길 1" },
      { cust_id: 55, cust_seq: 2, reg_date: "20260301", addr: "어느 길 2", tel: "02-999-9999" },
    ];
    expect(findAnonymousCustomersWithDetails(withHistory, { cust_id: 55 }, onServer)).toEqual([
      { cust_id: 1, addrRows: 1 },
    ]);
    // 서버에 공용 익명의 주소 이력이 없으면 파일의 이력이 모두 사라진다.
    expect(findAnonymousCustomersWithDetails(withHistory, { cust_id: 55 }, [])).toEqual([
      { cust_id: 1, addrRows: 2 },
    ]);
  });
});

describe("checkRestoreBlockers / describeBlockers", () => {
  const source = src({
    organ: [{ org_id: 1, org_sec_cd: 50 }],
    customer: [
      { cust_id: 5, cust_sec_cd: 777, name: "거래처" },
      { cust_id: 7, cust_sec_cd: 63, name: "익명", tel: "02-000-0000" },
    ],
    accBook: [{ acc_sec_cd: 85, item_sec_cd: 86 }],
    estate: [{ estate_sec_cd: 778 }],
    codevalue: [{ cv_id: 777, cv_name: "이전 거래처 구분" }],
  });

  it("전체 교체: 없는 코드와 내용 있는 익명 행을 함께 찾는다", async () => {
    const blockers = await checkRestoreBlockers(lookup([50, 63, 86]), source, {
      replaceOrgData: true,
      sharedAnonymous: { cust_id: 1 },
    });

    expect(hasBlockers(blockers)).toBe(true);
    expect(blockers.missingCodes.map((m) => m.cv_id)).toEqual([85, 777, 778]);
    expect(blockers.anonymousCustomersWithDetails).toEqual([{ cust_id: 7, addrRows: 0 }]);

    const [codes, anonymous] = describeBlockers(blockers);
    expect(codes).toContain("85 — 거래(계정) 1건");
    expect(codes).toContain("777(이전 거래처 구분) — 거래처 1건");
    expect(codes).toContain("778 — 재산 1건");
    expect(codes).toContain("관리자가 코드표에 이 코드를 먼저 등록");
    expect(anonymous).toContain("파일의 거래처 번호: 7");
    expect(anonymous).not.toContain("02-000-0000"); // 개인정보는 싣지 않는다
  });

  it("공용 익명의 주소 이력을 넘겨받아 비교한다", async () => {
    const withAddr = src({
      organ: [{ org_id: 1, org_sec_cd: 50 }],
      customer: [{ cust_id: 1, cust_sec_cd: 63, name: "익명" }],
      customerAddr: [{ cust_id: 1, cust_seq: 1, addr: "어느 길 1" }],
    });
    const opts = { replaceOrgData: true, sharedAnonymous: { cust_id: 1 } };

    const same = await checkRestoreBlockers(lookup([50]), withAddr, {
      ...opts,
      sharedAnonymousAddr: [{ cust_id: 1, cust_seq: 1, addr: "어느 길 1" }],
    });
    expect(hasBlockers(same)).toBe(false);

    const different = await checkRestoreBlockers(lookup([50]), withAddr, {
      ...opts,
      sharedAnonymousAddr: [{ cust_id: 1, cust_seq: 1, addr: "다른 길" }],
    });
    expect(different.anonymousCustomersWithDetails).toEqual([{ cust_id: 1, addrRows: 1 }]);
    expect(describeBlockers(different)[0]).toContain("이 서버의 공용 익명에는 없는");
  });

  it("거래 유지: 거래처·거래·재산·익명 행은 쓰지 않으므로 막지 않는다", async () => {
    const blockers = await checkRestoreBlockers(lookup([50]), source, {
      replaceOrgData: false,
      sharedAnonymous: null,
    });
    expect(blockers).toEqual({ missingCodes: [], anonymousCustomersWithDetails: [] });
    expect(hasBlockers(blockers)).toBe(false);
    expect(describeBlockers(blockers)).toEqual([]);
  });
});
