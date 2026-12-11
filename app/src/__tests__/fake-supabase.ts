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
 *
 * **실제 DB 가 거부하는 쓰기는 여기서도 거부한다**(`PFAM_SCHEMA` — 마이그레이션 001·002·007·
 * 011·024 의 제약을 옮긴 것). 통과시키면 "테스트는 녹색인데 운영 DB 는 실패"가 된다.
 *  - PK·유니크(부분 유니크 인덱스 포함) 중복 → 23505
 *  - FK: 없는 행을 가리키는 insert/update → 23503, 참조되는 행 delete → 23503(CASCADE 는 따라 지움)
 *  - GENERATED ALWAYS 컬럼에 값을 직접 넣음 → 428C9
 *  - upsert 의 onConflict 가 PK·유니크 제약과 맞지 않음 → 42P10, 한 문장에 같은 키 두 번 → 21000
 *  - 한 문장(여러 행)은 전부 반영되거나 전부 거부된다.
 * NOT NULL·길이·타입은 흉내 내지 않는다. `seed()` 는 검사 없이 넣는다(이미 있는 자료 재현용).
 * `failOn()` 으로 특정 호출에 DB 오류를 주입하고, `maxRows` 로 서버 행 한도를 흉내 낸다.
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

export interface FakeError {
  message: string;
  code?: string;
  details?: string;
}

interface ForeignKey {
  col: string;
  ref: string;
  refCol: string;
  onDelete?: "cascade";
}
interface UniqueIndex {
  name: string;
  cols: string[];
  /** 부분 유니크 인덱스의 WHERE. 없으면 전체 행 대상. */
  where?: (row: Row) => boolean;
}
interface TableSchema {
  pk?: string[];
  /** 자동 채번 컬럼. always=true 면 GENERATED ALWAYS(값을 직접 넣을 수 없다). */
  auto?: { col: string; always: boolean };
  unique?: UniqueIndex[];
  fk?: ForeignKey[];
}

const identity = (col: string) => ({ pk: [col], auto: { col, always: true } });

/** pfam 스키마의 실제 제약. 테이블을 새로 쓰는 테스트는 여기에 먼저 적는다. */
export const PFAM_SCHEMA: Record<string, TableSchema> = {
  codeset: { pk: ["cs_id"] },
  codevalue: { pk: ["cv_id"], fk: [{ col: "cs_id", ref: "codeset", refCol: "cs_id" }] },
  organ: { ...identity("org_id"), fk: [{ col: "org_sec_cd", ref: "codevalue", refCol: "cv_id" }] },
  user_organ: {
    ...identity("id"),
    unique: [{ name: "user_organ_user_id_org_id_key", cols: ["user_id", "org_id"] }],
    fk: [{ col: "org_id", ref: "organ", refCol: "org_id" }],
  },
  customer: {
    ...identity("cust_id"),
    // scripts/024: 공용 익명(org_id NULL ∧ name='익명')은 한 행만.
    unique: [
      {
        name: "customer_shared_anon_uniq",
        cols: ["name"],
        where: (r) => (r.org_id === null || r.org_id === undefined) && r.name === "익명",
      },
    ],
    fk: [{ col: "cust_sec_cd", ref: "codevalue", refCol: "cv_id" }],
  },
  customer_addr: {
    pk: ["cust_id", "cust_seq"],
    fk: [{ col: "cust_id", ref: "customer", refCol: "cust_id" }],
  },
  acc_rel: { ...identity("acc_rel_id"), fk: [{ col: "org_sec_cd", ref: "codevalue", refCol: "cv_id" }] },
  acc_book: {
    ...identity("acc_book_id"),
    fk: [
      { col: "org_id", ref: "organ", refCol: "org_id" },
      { col: "cust_id", ref: "customer", refCol: "cust_id" },
    ],
  },
  // acc_book_bak·accbooksend 에는 FK 가 없다(001).
  acc_book_bak: { ...identity("bak_id") },
  accbooksend: {},
  estate: {
    ...identity("estate_id"),
    fk: [
      { col: "org_id", ref: "organ", refCol: "org_id" },
      { col: "estate_sec_cd", ref: "codevalue", refCol: "cv_id" },
    ],
  },
  opinion: { pk: ["org_id"], fk: [{ col: "org_id", ref: "organ", refCol: "org_id" }] },
  // 002: PK 는 id(자동 채번). org_id 는 비고유 인덱스뿐 — ON CONFLICT (org_id) 는 성립하지 않는다.
  col_organ: { ...identity("id"), fk: [{ col: "org_id", ref: "organ", refCol: "org_id" }] },
  sum_rept: { ...identity("sum_rept_id"), fk: [{ col: "org_id", ref: "organ", refCol: "org_id" }] },
  alarm: { pk: ["year", "org_id", "chk_yn"] },
  backup_history: { ...identity("id"), fk: [{ col: "org_id", ref: "organ", refCol: "org_id" }] },
  evidence_file: {
    pk: ["file_id"],
    auto: { col: "file_id", always: false },
    fk: [{ col: "acc_book_id", ref: "acc_book", refCol: "acc_book_id", onDelete: "cascade" }],
  },
};

const isNil = (v: unknown) => v === null || v === undefined;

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
  error: FakeError | null;
  count?: number;
}

export function createFakeSupabase() {
  const tables: Record<string, Row[]> = {};
  const ops: FakeOp[] = [];
  const uploads: Array<{ path: string }> = [];
  const injected: Array<{ match: (op: FakeOp) => boolean; error: FakeError; times: number }> = [];
  const settings = { maxRows: null as number | null };
  let seq = 9000;
  const rowsOf = (t: string) => (tables[t] ??= []);

  /** row 가 (자기 자신을 뺀) others 와 함께 있을 수 있는가 — PK·유니크·FK. cols 가 있으면 그 컬럼이 걸린 제약만. */
  function checkRow(table: string, row: Row, others: Row[], cols?: ReadonlySet<string>): FakeError | null {
    const schema = PFAM_SCHEMA[table];
    if (!schema) return null;
    const touched = (list: string[]) => !cols || list.some((c) => cols.has(c));
    const sameKey = (a: Row, b: Row, keys: string[]) => keys.every((k) => looseEq(a[k], b[k]));

    if (schema.pk && touched(schema.pk)) {
      const missing = schema.pk.find((k) => isNil(row[k]));
      if (missing) {
        return { code: "23502", message: `null value in column "${missing}" of relation "${table}" violates not-null constraint` };
      }
      if (others.some((o) => sameKey(o, row, schema.pk!))) {
        return {
          code: "23505",
          message: `duplicate key value violates unique constraint "${table}_pkey"`,
          details: `Key (${schema.pk.join(", ")})=(${schema.pk.map((k) => row[k]).join(", ")}) already exists.`,
        };
      }
    }
    for (const u of schema.unique ?? []) {
      const applies = (r: Row) => (!u.where || u.where(r)) && u.cols.every((c) => !isNil(r[c]));
      // 부분 인덱스는 WHERE 에 쓰인 컬럼이 바뀌어도 다시 본다 → cols 로 거르지 않는다.
      if (!applies(row)) continue;
      if (others.some((o) => applies(o) && sameKey(o, row, u.cols))) {
        return {
          code: "23505",
          message: `duplicate key value violates unique constraint "${u.name}"`,
          details: `Key (${u.cols.join(", ")})=(${u.cols.map((c) => row[c]).join(", ")}) already exists.`,
        };
      }
    }
    for (const fk of schema.fk ?? []) {
      if (cols && !cols.has(fk.col)) continue;
      const v = row[fk.col];
      if (isNil(v)) continue;
      if (!rowsOf(fk.ref).some((r) => looseEq(r[fk.refCol], v))) {
        return {
          code: "23503",
          message: `insert or update on table "${table}" violates foreign key constraint "${table}_${fk.col}_fkey"`,
          details: `Key (${fk.col})=(${String(v)}) is not present in table "${fk.ref}".`,
        };
      }
    }
    return null;
  }

  /** removed 를 지워도 되는가. 되면 CASCADE 로 함께 지울 (table, row) 목록을 돌려준다. */
  function checkDelete(table: string, removed: Row[]): { error: FakeError } | { cascade: Array<[string, Row]> } {
    const cascade: Array<[string, Row]> = [];
    for (const [child, schema] of Object.entries(PFAM_SCHEMA)) {
      for (const fk of schema.fk ?? []) {
        if (fk.ref !== table) continue;
        for (const gone of removed) {
          const refs = rowsOf(child).filter(
            (c) => !isNil(c[fk.col]) && looseEq(c[fk.col], gone[fk.refCol]) && !(child === table && removed.includes(c)),
          );
          if (refs.length === 0) continue;
          if (fk.onDelete === "cascade") {
            for (const c of refs) cascade.push([child, c]);
            continue;
          }
          return {
            error: {
              code: "23503",
              message: `update or delete on table "${table}" violates foreign key constraint "${child}_${fk.col}_fkey" on table "${child}"`,
              details: `Key (${fk.refCol})=(${String(gone[fk.refCol])}) is still referenced from table "${child}".`,
            },
          };
        }
      }
    }
    return { cascade };
  }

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
      const op: FakeOp = {
        table: this.table,
        op: this.op,
        filters: [...this.filters],
        payload: this.payload === undefined ? undefined : structuredClone(this.payload),
      };
      ops.push(op);

      const inject = injected.find((i) => i.times > 0 && i.match(op));
      if (inject) {
        inject.times--;
        return { data: null, error: { ...inject.error } };
      }
      const schema = PFAM_SCHEMA[this.table];
      const fail = (error: FakeError): Result => ({ data: null, error });

      if (this.op === "select") {
        let out = all.filter(hit);
        for (const o of [...this.orders].reverse()) {
          out = [...out].sort((a, b) => (o.asc ? 1 : -1) * compare(a[o.col], b[o.col]));
        }
        const count = out.length;
        if (this.limitN !== null) out = out.slice(0, this.limitN);
        if (settings.maxRows !== null) out = out.slice(0, settings.maxRows);
        return { data: this.head ? null : out.map((r) => ({ ...r })), error: null, count };
      }
      if (this.op === "insert") {
        const list = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
        const staged: Row[] = [];
        for (const p of list) {
          const row: Row = { ...p };
          const auto = schema?.auto;
          if (auto) {
            if (isNil(row[auto.col])) row[auto.col] = ++seq;
            else if (auto.always) {
              return fail({ code: "428C9", message: `cannot insert a non-DEFAULT value into column "${auto.col}"` });
            }
          }
          const err = checkRow(this.table, row, [...all, ...staged]);
          if (err) return fail(err);
          staged.push(row);
        }
        all.push(...staged);
        return { data: staged.map((r) => ({ ...r })), error: null };
      }
      if (this.op === "update") {
        const patch = this.payload as Row;
        const cols = new Set(Object.keys(patch));
        const changed = all.filter(hit);
        const next = changed.map((r) => ({ ...r, ...patch }));
        const untouched = all.filter((r) => !changed.includes(r));
        for (let i = 0; i < next.length; i++) {
          const err = checkRow(this.table, next[i], [...untouched, ...next.slice(0, i)], cols);
          if (err) return fail(err);
        }
        changed.forEach((r, i) => Object.assign(r, next[i]));
        return { data: changed.map((r) => ({ ...r })), error: null };
      }
      if (this.op === "delete") {
        const removed = all.filter(hit);
        const checked = checkDelete(this.table, removed);
        if ("error" in checked) return fail(checked.error);
        tables[this.table] = all.filter((r) => !removed.includes(r));
        for (const [child, row] of checked.cascade) {
          tables[child] = rowsOf(child).filter((r) => r !== row);
        }
        return { data: removed, error: null };
      }
      // upsert — 충돌 대상은 PK 또는 (부분이 아닌) 유니크 제약과 정확히 맞아야 한다.
      if (!schema) {
        throw new Error(`fake-supabase: PFAM_SCHEMA 에 없는 테이블에 upsert 했습니다: ${this.table}`);
      }
      const keys = this.onConflict
        ? this.onConflict.split(",").map((k) => k.trim()).filter(Boolean)
        : (schema.pk ?? []);
      const sameSet = (a: string[]) => a.length === keys.length && a.every((k) => keys.includes(k));
      const targetOk =
        keys.length > 0 &&
        ((schema.pk && sameSet(schema.pk)) || (schema.unique ?? []).some((u) => !u.where && sameSet(u.cols)));
      if (!targetOk) {
        return fail({
          code: "42P10",
          message: "there is no unique or exclusion constraint matching the ON CONFLICT specification",
        });
      }
      const list = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
      const work = all.map((r) => ({ ...r }));
      const touchedRows = new Set<Row>();
      const out: Row[] = [];
      for (const p of list) {
        const existing = work.find((r) => keys.every((k) => !isNil(p[k]) && looseEq(r[k], p[k])));
        if (existing) {
          if (touchedRows.has(existing)) {
            return fail({ code: "21000", message: "ON CONFLICT DO UPDATE command cannot affect row a second time" });
          }
          const merged = { ...existing, ...p };
          const err = checkRow(this.table, merged, work.filter((r) => r !== existing), new Set(Object.keys(p)));
          if (err) return fail(err);
          Object.assign(existing, merged);
          touchedRows.add(existing);
          out.push(existing);
          continue;
        }
        const row: Row = { ...p };
        const auto = schema.auto;
        if (auto) {
          if (isNil(row[auto.col])) row[auto.col] = ++seq;
          else if (auto.always) {
            return fail({ code: "428C9", message: `cannot insert a non-DEFAULT value into column "${auto.col}"` });
          }
        }
        const err = checkRow(this.table, row, work);
        if (err) return fail(err);
        work.push(row);
        touchedRows.add(row);
        out.push(row);
      }
      tables[this.table] = work;
      return { data: out.map((r) => ({ ...r })), error: null };
    }

    single(): Promise<Result> {
      const r = this.run();
      if (r.error) return Promise.resolve({ data: null, error: r.error });
      const first = (r.data as Row[] | null)?.[0] ?? null;
      return Promise.resolve({ data: first, error: first ? null : { message: "no rows", code: "PGRST116" } });
    }
    maybeSingle(): Promise<Result> {
      const r = this.run();
      if (r.error) return Promise.resolve({ data: null, error: r.error });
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
    /** 테이블·호출 기록·주입한 오류·행 한도를 비운다(같은 client 객체를 계속 쓴다). */
    reset() {
      for (const k of Object.keys(tables)) delete tables[k];
      ops.length = 0;
      uploads.length = 0;
      injected.length = 0;
      settings.maxRows = null;
    },
    /** match 에 걸리는 다음 호출 times 번을 DB 오류로 끝낸다(상태는 바뀌지 않는다). */
    failOn(match: (op: FakeOp) => boolean, error: FakeError, times = 1) {
      injected.push({ match, error, times });
    },
    /** 서버 행 한도(PostgREST max-rows) 흉내 — select 가 이 건수까지만 돌려준다. */
    set maxRows(n: number | null) {
      settings.maxRows = n;
    },
    get maxRows() {
      return settings.maxRows;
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
