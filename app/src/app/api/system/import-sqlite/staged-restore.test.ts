import { describe, it, expect } from "vitest";
import {
  RestoreWriteError,
  describeDbError,
  isAnonymousPlaceholderCustomer,
  runUndo,
} from "./staged-restore";

describe("isAnonymousPlaceholderCustomer — '익명' 행을 공용 익명으로 볼 수 있는가", () => {
  const anon = (extra: Record<string, unknown> = {}) => ({
    cust_id: 3, cust_sec_cd: 63, name: "익명", reg_num: "9999", ...extra,
  });

  it("식별 정보도 주소 이력도 없는 '익명'만 자리표시다", () => {
    expect(isAnonymousPlaceholderCustomer(anon(), false)).toBe(true);
    expect(isAnonymousPlaceholderCustomer(anon({ reg_num: null }), false)).toBe(true);
    expect(isAnonymousPlaceholderCustomer(anon({ reg_num: "", tel: "  " }), false)).toBe(true);
  });

  it.each([
    ["주민·사업자번호", { reg_num: "800101" }],
    ["전화", { tel: "010-1111-2222" }],
    ["주소", { addr: "서울" }],
    ["상세주소", { addr_detail: "101호" }],
    ["우편번호", { post: "04524" }],
    ["직업", { job: "회사원" }],
    ["비고", { bigo: "메모" }],
  ])("%s 가 적혀 있으면 기관의 거래처다", (_label, extra) => {
    expect(isAnonymousPlaceholderCustomer(anon(extra), false)).toBe(false);
  });

  it("주소 이력이 있으면 기관의 거래처다", () => {
    expect(isAnonymousPlaceholderCustomer(anon(), true)).toBe(false);
  });

  it("이름이 '익명'이 아니면 해당 없다", () => {
    expect(isAnonymousPlaceholderCustomer(anon({ name: "익명 후원자" }), false)).toBe(false);
    expect(isAnonymousPlaceholderCustomer(anon({ name: null }), false)).toBe(false);
  });
});

describe("describeDbError · RestoreWriteError", () => {
  it("메시지·상세·코드를 한 줄로 만든다", () => {
    expect(
      describeDbError({ message: "violates foreign key", details: "Key (cust_sec_cd)=(777)", code: "23503" }),
    ).toBe("violates foreign key — Key (cust_sec_cd)=(777) [23503]");
    expect(describeDbError({ message: "timeout" })).toBe("timeout");
    expect(describeDbError(null)).toBe("알 수 없는 오류");
  });

  it("어느 테이블·어느 행에서 실패했는지 담는다", () => {
    const err = new RestoreWriteError("CUSTOMER", { message: "dup", code: "23505" }, "CUST_ID=6");
    expect(err.message).toBe("CUSTOMER(CUST_ID=6): dup [23505]");
    expect(err).toMatchObject({ table: "CUSTOMER", fileRef: "CUST_ID=6", dbCode: "23505" });
  });

  it("무결성·자료 형식 오류만 '파일 내용을 DB 가 거부'로 본다", () => {
    expect(new RestoreWriteError("T", { message: "m", code: "23503" }).rejectedByConstraint).toBe(true);
    expect(new RestoreWriteError("T", { message: "m", code: "22001" }).rejectedByConstraint).toBe(true);
    expect(new RestoreWriteError("T", { message: "m", code: "57014" }).rejectedByConstraint).toBe(false);
    expect(new RestoreWriteError("T", { message: "m" }).rejectedByConstraint).toBe(false);
  });
});

describe("runUndo", () => {
  it("등록의 역순으로 실행하고, 실패한 단계가 있어도 나머지를 계속 되돌린다", async () => {
    const order: string[] = [];
    const failures = await runUndo([
      { label: "customer", run: async () => { order.push("customer"); } },
      { label: "acc_book", run: async () => { order.push("acc_book"); throw new Error("timeout"); } },
      { label: "estate", run: async () => { order.push("estate"); } },
    ]);

    expect(order).toEqual(["estate", "acc_book", "customer"]);
    expect(failures).toEqual(["acc_book: timeout"]);
  });
});
