import { describe, it, expect, beforeEach } from "vitest";
import { createFakeSupabase } from "./fake-supabase";

/**
 * 인메모리 DB 대역이 실제 DB(pfam 스키마)가 거부하는 쓰기를 통과시키지 않는지 확인한다.
 * 대역이 느슨하면 라우트 테스트가 녹색이어도 운영 DB 에서 실패한다.
 */
const fake = createFakeSupabase();
const db = fake.client;

beforeEach(() => {
  fake.reset();
  fake.seed({
    codevalue: [{ cv_id: 63 }, { cv_id: 90 }],
    organ: [{ org_id: 10, org_sec_cd: 90 }, { org_id: 11, org_sec_cd: 90 }],
    customer: [
      { cust_id: 1, org_id: null, name: "익명", cust_sec_cd: 63 },
      { cust_id: 100, org_id: 10, name: "우리거래처", cust_sec_cd: 63 },
    ],
    acc_book: [{ acc_book_id: 50, org_id: 11, cust_id: 100 }],
    col_organ: [{ id: 1, org_id: 10, org_sec_cd: 90, org_name: "취합기관" }],
    alarm: [{ year: "2026", org_id: 10, type: 1, chk_yn: "Y" }],
    evidence_file: [{ file_id: 1, acc_book_id: 50, org_id: 11 }],
  });
});

describe("fake-supabase — upsert 의 충돌 대상", () => {
  it("고유 제약이 없는 컬럼(col_organ.org_id)으로는 upsert 할 수 없다(42P10)", async () => {
    const { error } = await db
      .from("col_organ")
      .upsert({ org_id: 10, org_sec_cd: 90, org_name: "바뀐 이름" }, { onConflict: "org_id" });

    expect(error?.code).toBe("42P10");
    expect(fake.tables.col_organ).toEqual([{ id: 1, org_id: 10, org_sec_cd: 90, org_name: "취합기관" }]);
  });

  it("PK 와 일치하는 충돌 대상은 받아들인다(alarm)", async () => {
    const { error } = await db
      .from("alarm")
      .upsert({ year: "2026", org_id: 10, type: 7, chk_yn: "Y" }, { onConflict: "year,org_id,chk_yn" });

    expect(error).toBeNull();
    expect(fake.tables.alarm).toEqual([{ year: "2026", org_id: 10, type: 7, chk_yn: "Y" }]);
  });

  it("한 문장에 같은 키가 두 번 오면 거부하고 아무것도 바꾸지 않는다(21000)", async () => {
    const { error } = await db.from("alarm").upsert(
      [
        { year: "2027", org_id: 10, type: 1, chk_yn: "Y" },
        { year: "2027", org_id: 10, type: 2, chk_yn: "Y" },
      ],
      { onConflict: "year,org_id,chk_yn" },
    );

    expect(error?.code).toBe("21000");
    expect(fake.tables.alarm).toHaveLength(1);
  });

  it("부분 유니크 인덱스는 충돌 대상이 될 수 없다", async () => {
    const { error } = await db
      .from("customer")
      .upsert({ name: "익명", org_id: null, cust_sec_cd: 63 }, { onConflict: "name" });
    expect(error?.code).toBe("42P10");
  });
});

describe("fake-supabase — 유니크·PK", () => {
  it("공용 익명(org_id NULL ∧ name='익명')은 두 번째 행을 넣을 수 없다(23505)", async () => {
    const { error } = await db.from("customer").insert({ name: "익명", org_id: null, cust_sec_cd: 63 });
    expect(error?.code).toBe("23505");
    expect(fake.tables.customer).toHaveLength(2);
  });

  it("기관이 따로 둔 '익명' 거래처는 넣을 수 있다", async () => {
    const { error } = await db.from("customer").insert({ name: "익명", org_id: 10, cust_sec_cd: 63 });
    expect(error).toBeNull();
  });

  it("GENERATED ALWAYS 컬럼에는 값을 직접 넣을 수 없다(428C9)", async () => {
    const { error } = await db
      .from("customer")
      .insert({ cust_id: 555, name: "번호 지정", org_id: 10, cust_sec_cd: 63 });
    expect(error?.code).toBe("428C9");
  });

  it("복합 PK 중복을 거부한다", async () => {
    const { error } = await db.from("alarm").insert({ year: "2026", org_id: 10, type: 9, chk_yn: "Y" });
    expect(error?.code).toBe("23505");
  });
});

describe("fake-supabase — FK", () => {
  it("없는 거래처를 가리키는 거래는 넣을 수 없다(23503)", async () => {
    const { error } = await db.from("acc_book").insert({ org_id: 10, cust_id: 9999 });
    expect(error?.code).toBe("23503");
    expect(error?.details).toContain("cust_id");
  });

  it("없는 코드를 가리키는 거래처는 넣을 수 없다(23503)", async () => {
    const { error } = await db.from("customer").insert({ name: "코드 없음", org_id: 10, cust_sec_cd: 777 });
    expect(error?.code).toBe("23503");
  });

  it("여러 행 insert 는 한 행이라도 거부되면 전부 들어가지 않는다", async () => {
    const { error } = await db.from("acc_book").insert([
      { org_id: 10, cust_id: 100 },
      { org_id: 10, cust_id: 9999 },
    ]);
    expect(error?.code).toBe("23503");
    expect(fake.tables.acc_book).toHaveLength(1);
  });

  it("다른 행이 참조하는 거래처는 지울 수 없다(23503) — 문장 전체가 거부된다", async () => {
    const { error } = await db.from("customer").delete().eq("org_id", 10);
    expect(error?.code).toBe("23503");
    expect(fake.tables.customer).toHaveLength(2);
  });

  it("ON DELETE CASCADE(evidence_file)는 거래를 지울 때 함께 지워진다", async () => {
    const { error } = await db.from("acc_book").delete().eq("acc_book_id", 50);
    expect(error).toBeNull();
    expect(fake.tables.evidence_file).toEqual([]);
  });

  it("update 로 없는 행을 가리키게 할 수 없다", async () => {
    const { error } = await db.from("acc_book").update({ cust_id: 9999 }).eq("acc_book_id", 50);
    expect(error?.code).toBe("23503");
    expect(fake.tables.acc_book[0].cust_id).toBe(100);
  });
});

describe("fake-supabase — 오류 주입·행 한도", () => {
  it("failOn 은 걸린 호출만 실패시키고 상태를 바꾸지 않는다", async () => {
    fake.failOn((op) => op.table === "customer" && op.op === "insert", { message: "주입한 오류" });

    const first = await db.from("customer").insert({ name: "첫 시도", org_id: 10, cust_sec_cd: 63 });
    const second = await db.from("customer").insert({ name: "둘째 시도", org_id: 10, cust_sec_cd: 63 });

    expect(first.error?.message).toBe("주입한 오류");
    expect(second.error).toBeNull();
    expect(fake.tables.customer.map((c) => c.name)).toEqual(["익명", "우리거래처", "둘째 시도"]);
  });

  it("maxRows 는 select 결과를 그 건수로 자른다", async () => {
    fake.maxRows = 1;
    const { data } = await db.from("customer").select("*").limit(100);
    expect(data).toHaveLength(1);
  });
});
