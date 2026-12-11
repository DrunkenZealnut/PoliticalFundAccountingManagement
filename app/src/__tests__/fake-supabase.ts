/**
 * 라우트 테스트용 인메모리 supabase 대역.
 *
 * `from(table)` 체인의 필터(eq/in/is/...)를 실제로 적용해 행을 돌려주므로, "어느 기관
 * 행이 읽히고/바뀌는가"를 상태로 검증할 수 있다. 모든 호출은 `ops` 에 남아 쿼리에 걸린
 * 조건(예: org_id 스코프)도 확인할 수 있다.
 *
 * 지원: select(head count 포함)·insert·update·delete·upsert, eq/neq/in/is/not/gte/lte/gt/lt/
 * ilike/or(무시)/order/limit, single/maybeSingle, rpc(빈 결과), storage(업로드 기록).
 * 조인 select(`customer:cust_id(...)`)는 지원하지 않는다(조인 컬럼 없이 행만 돌려준다).
 */
export type Row = Record<string, unknown>;

type FilterKind = "eq" | "neq" | "in" | "is" | "notNull" | "gte" | "lte" | "gt" | "lt" | "ilike";
export interface FakeFilter {
  kind: FilterKind;
  col: string;
  val: unknown;
}
export interface FakeOp {
  table: string;
  op: "select" | "insert" | "update" | "delete" | "upsert";
  filters: FakeFilter[];
  payload?: unknown;
}

/** insert 시 값이 없으면 자동 채번하는 PK 컬럼. */
const AUTO_PK: Record<string, string> = {
  acc_book: "acc_book_id",
  acc_book_bak: "bak_id",
  customer: "cust_id",
  evidence_file: "file_id",
  acc_rel: "acc_rel_id",
  estate: "estate_id",
  sum_rept: "sum_rept_id",
};

function looseEq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a) === String(b);
}

function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function matches(row: Row, f: FakeFilter): boolean {
  const v = row[f.col];
  switch (f.kind) {
    case "eq":
      return looseEq(v, f.val);
    case "neq":
      return !looseEq(v, f.val);
    case "in":
      return (f.val as unknown[]).some((x) => looseEq(v, x));
    case "is":
      return f.val === null ? v === null || v === undefined : v === f.val;
    case "notNull":
      return v !== null && v !== undefined;
    case "gte":
      return compare(v, f.val) >= 0;
    case "lte":
      return compare(v, f.val) <= 0;
    case "gt":
      return compare(v, f.val) > 0;
    case "lt":
      return compare(v, f.val) < 0;
    case "ilike":
      return String(v ?? "")
        .toLowerCase()
        .includes(String(f.val).replace(/%/g, "").toLowerCase());
  }
}

interface Result {
  data: unknown;
  error: { message: string } | null;
  count?: number;
}

export function createFakeSupabase() {
  const tables: Record<string, Row[]> = {};
  const ops: FakeOp[] = [];
  const uploads: Array<{ path: string }> = [];
  let seq = 9000;
  const rowsOf = (t: string) => (tables[t] ??= []);

  class Query implements PromiseLike<Result> {
    private op: FakeOp["op"] = "select";
    private filters: FakeFilter[] = [];
    private payload: unknown;
    private head = false;
    private limitN: number | null = null;
    private orders: Array<{ col: string; asc: boolean }> = [];
    private onConflict: string | null = null;

    constructor(private table: string) {}

    select(_cols?: string, opts?: { head?: boolean }) {
      if (this.op === "select") this.head = !!opts?.head;
      return this;
    }
    insert(payload: unknown) {
      this.op = "insert";
      this.payload = payload;
      return this;
    }
    update(payload: unknown) {
      this.op = "update";
      this.payload = payload;
      return this;
    }
    delete() {
      this.op = "delete";
      return this;
    }
    upsert(payload: unknown, opts?: { onConflict?: string }) {
      this.op = "upsert";
      this.payload = payload;
      this.onConflict = opts?.onConflict ?? null;
      return this;
    }
    private add(kind: FilterKind, col: string, val: unknown) {
      this.filters.push({ kind, col, val });
      return this;
    }
    eq(col: string, val: unknown) {
      return this.add("eq", col, val);
    }
    neq(col: string, val: unknown) {
      return this.add("neq", col, val);
    }
    in(col: string, val: unknown[]) {
      return this.add("in", col, val);
    }
    is(col: string, val: unknown) {
      return this.add("is", col, val);
    }
    gte(col: string, val: unknown) {
      return this.add("gte", col, val);
    }
    lte(col: string, val: unknown) {
      return this.add("lte", col, val);
    }
    gt(col: string, val: unknown) {
      return this.add("gt", col, val);
    }
    lt(col: string, val: unknown) {
      return this.add("lt", col, val);
    }
    ilike(col: string, val: unknown) {
      return this.add("ilike", col, val);
    }
    not(col: string, operator: string, val: unknown) {
      if (operator === "is" && val === null) return this.add("notNull", col, null);
      return this.add("neq", col, val);
    }
    or() {
      return this;
    }
    order(col: string, opts?: { ascending?: boolean }) {
      this.orders.push({ col, asc: opts?.ascending !== false });
      return this;
    }
    limit(n: number) {
      this.limitN = n;
      return this;
    }

    private run(): Result {
      const all = rowsOf(this.table);
      const hit = (r: Row) => this.filters.every((f) => matches(r, f));
      ops.push({
        table: this.table,
        op: this.op,
        filters: [...this.filters],
        payload: this.payload === undefined ? undefined : structuredClone(this.payload),
      });

      if (this.op === "select") {
        let out = all.filter(hit);
        for (const o of [...this.orders].reverse()) {
          out = [...out].sort((a, b) => (o.asc ? 1 : -1) * compare(a[o.col], b[o.col]));
        }
        const count = out.length;
        if (this.limitN !== null) out = out.slice(0, this.limitN);
        return { data: this.head ? null : out.map((r) => ({ ...r })), error: null, count };
      }
      if (this.op === "insert") {
        const list = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
        const pk = AUTO_PK[this.table];
        const inserted = list.map((p) => {
          const row: Row = { ...p };
          if (pk && (row[pk] === null || row[pk] === undefined)) row[pk] = ++seq;
          all.push(row);
          return { ...row };
        });
        return { data: inserted, error: null };
      }
      if (this.op === "update") {
        const changed = all.filter(hit);
        for (const r of changed) Object.assign(r, this.payload as Row);
        return { data: changed.map((r) => ({ ...r })), error: null };
      }
      if (this.op === "delete") {
        const removed = all.filter(hit);
        tables[this.table] = all.filter((r) => !hit(r));
        return { data: removed, error: null };
      }
      // upsert
      const keys = (this.onConflict ?? "").split(",").map((k) => k.trim()).filter(Boolean);
      const list = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
      for (const p of list) {
        const existing =
          keys.length > 0 ? all.find((r) => keys.every((k) => looseEq(r[k], p[k]))) : undefined;
        if (existing) Object.assign(existing, p);
        else all.push({ ...p });
      }
      return { data: list.map((r) => ({ ...r })), error: null };
    }

    single(): Promise<Result> {
      const r = this.run();
      const first = (r.data as Row[] | null)?.[0] ?? null;
      return Promise.resolve({ data: first, error: first ? null : { message: "no rows" } });
    }
    maybeSingle(): Promise<Result> {
      const r = this.run();
      return Promise.resolve({ data: (r.data as Row[] | null)?.[0] ?? null, error: null });
    }
    then<A = Result, B = never>(
      onfulfilled?: ((value: Result) => A | PromiseLike<A>) | null,
      onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
      return Promise.resolve()
        .then(() => this.run())
        .then(onfulfilled, onrejected);
    }
  }

  const bucket = {
    upload: (path: string) => {
      uploads.push({ path });
      return Promise.resolve({ error: null });
    },
    remove: () => Promise.resolve({ error: null }),
    createSignedUrls: (paths: string[]) =>
      Promise.resolve({ data: paths.map((p) => ({ path: p, signedUrl: `signed:${p}` })), error: null }),
  };

  const client = {
    from: (table: string) => new Query(table),
    rpc: () => Promise.resolve({ data: [], error: null }),
    storage: {
      getBucket: () => Promise.resolve({ data: { name: "evidence" } }),
      createBucket: () => Promise.resolve({}),
      from: () => bucket,
    },
  };

  return {
    client,
    tables,
    ops,
    uploads,
    /** 테이블·호출 기록을 비운다(같은 client 객체를 계속 쓴다). */
    reset() {
      for (const k of Object.keys(tables)) delete tables[k];
      ops.length = 0;
      uploads.length = 0;
    },
    /** 테이블 내용을 통째로 넣는다(복사본). */
    seed(data: Record<string, Row[]>) {
      for (const [t, list] of Object.entries(data)) tables[t] = list.map((r) => ({ ...r }));
    },
    /** 이 테이블에 대한 쓰기(insert/update/delete/upsert) 호출. */
    writesTo(table: string): FakeOp[] {
      return ops.filter((o) => o.table === table && o.op !== "select");
    },
  };
}

export type FakeSupabase = ReturnType<typeof createFakeSupabase>;
