/**
 * Editing the same file together, live (owner's decision, 2026-12-02): the computer of the person who
 * invited is the only place where the order of changes is decided (central sequencing, as in Google Docs).
 * Each change says on which version it was made; the host moves it over the changes that arrived in
 * between, applies it, numbers it and sends it to everybody. Each client keeps one change in flight and
 * the next ones waiting, and moves the others' changes over them, so everybody ends with the same text.
 *
 * A change is a list of steps over the whole text, as in ot.js: a positive number keeps that many
 * characters, a negative one deletes them, a string inserts it. ui/ide.js has the same functions.
 */

export type Step = number | string;
export type Op = Step[];

// Plain checks (not type guards): a number is a keep or a delete by its sign, which types cannot say.
const isRetain = (s: unknown): boolean => typeof s === "number" && s > 0;
const isDelete = (s: unknown): boolean => typeof s === "number" && s < 0;
const isInsert = (s: unknown): s is string => typeof s === "string";

function retain(o: Op, n: number) {
  if (n <= 0) return;
  if (isRetain(o[o.length - 1])) (o[o.length - 1] as number) += n;
  else o.push(n);
}
function insert(o: Op, s: string) {
  if (!s) return;
  const last = o[o.length - 1];
  if (isInsert(last)) o[o.length - 1] = last + s;
  // An insert always comes before a delete at the same place: one way to write each change.
  else if (isDelete(last)) {
    const before = o[o.length - 2];
    if (isInsert(before)) o[o.length - 2] = before + s;
    else o.splice(o.length - 1, 0, s);
  } else o.push(s);
}
function del(o: Op, n: number) {
  if (n <= 0) return;
  if (isDelete(o[o.length - 1])) (o[o.length - 1] as number) -= n;
  else o.push(-n);
}

/** The length of text a change applies to, and of the text it gives. */
export function lengths(op: Op): { base: number; target: number } {
  let base = 0;
  let target = 0;
  for (const s of op) {
    if (isRetain(s)) {
      base += s as number;
      target += s as number;
    } else if (isDelete(s)) base -= s as number;
    else if (isInsert(s)) target += s.length;
  }
  return { base, target };
}

export function valid(op: unknown): op is Op {
  return Array.isArray(op) && op.length <= 10_000 && op.every((s) => (typeof s === "number" && Number.isInteger(s) && s !== 0) || (typeof s === "string" && s.length > 0 && s.length <= 1_000_000));
}

export function apply(text: string, op: Op): string {
  if (lengths(op).base !== text.length) throw new Error("op_length");
  let i = 0;
  let out = "";
  for (const s of op) {
    if (isRetain(s)) {
      out += text.slice(i, i + (s as number));
      i += s as number;
    } else if (isDelete(s)) i -= s as number;
    else out += s;
  }
  return out;
}

/** a and b made on the same text: [a over b, b over a]. A tie (two inserts at one place) puts a first. */
export function transform(op1: Op, op2: Op): [Op, Op] {
  if (lengths(op1).base !== lengths(op2).base) throw new Error("op_length");
  const a1: Op = [];
  const b1: Op = [];
  let i1 = 0;
  let i2 = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let a: any = op1[i1++];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let b: any = op2[i2++];
  for (;;) {
    if (a === undefined && b === undefined) break;
    if (isInsert(a)) {
      insert(a1, a);
      retain(b1, a.length);
      a = op1[i1++];
      continue;
    }
    if (isInsert(b)) {
      retain(a1, b.length);
      insert(b1, b);
      b = op2[i2++];
      continue;
    }
    if (a === undefined || b === undefined) throw new Error("op_length");
    let n: number;
    if (isRetain(a) && isRetain(b)) {
      if (a > b) {
        n = b;
        a -= b;
        b = op2[i2++];
      } else if (a === b) {
        n = b;
        a = op1[i1++];
        b = op2[i2++];
      } else {
        n = a;
        b -= a;
        a = op1[i1++];
      }
      retain(a1, n);
      retain(b1, n);
    } else if (isDelete(a) && isDelete(b)) {
      if (-a > -b) {
        a -= b;
        b = op2[i2++];
      } else if (a === b) {
        a = op1[i1++];
        b = op2[i2++];
      } else {
        b -= a;
        a = op1[i1++];
      }
    } else if (isDelete(a) && isRetain(b)) {
      if (-a > b) {
        n = b;
        a += b;
        b = op2[i2++];
      } else if (-a === b) {
        n = b;
        a = op1[i1++];
        b = op2[i2++];
      } else {
        n = -a;
        b += a;
        a = op1[i1++];
      }
      del(a1, n);
    } else if (isRetain(a) && isDelete(b)) {
      if (a > -b) {
        n = -b;
        a += b;
        b = op2[i2++];
      } else if (a === -b) {
        n = a;
        a = op1[i1++];
        b = op2[i2++];
      } else {
        n = a;
        b += a;
        a = op1[i1++];
      }
      del(b1, n);
    }
  }
  return [a1, b1];
}

/** a then b, as one change. */
export function compose(op1: Op, op2: Op): Op {
  if (lengths(op1).target !== lengths(op2).base) throw new Error("op_length");
  const out: Op = [];
  let i1 = 0;
  let i2 = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let a: any = op1[i1++];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let b: any = op2[i2++];
  for (;;) {
    if (a === undefined && b === undefined) break;
    if (isDelete(a)) {
      del(out, -a);
      a = op1[i1++];
      continue;
    }
    if (isInsert(b)) {
      insert(out, b);
      b = op2[i2++];
      continue;
    }
    if (a === undefined || b === undefined) throw new Error("op_length");
    if (isRetain(a) && isRetain(b)) {
      if (a > b) {
        retain(out, b);
        a -= b;
        b = op2[i2++];
      } else if (a === b) {
        retain(out, a);
        a = op1[i1++];
        b = op2[i2++];
      } else {
        retain(out, a);
        b -= a;
        a = op1[i1++];
      }
    } else if (isInsert(a) && isDelete(b)) {
      if (a.length > -b) {
        a = a.slice(-b);
        b = op2[i2++];
      } else if (a.length === -b) {
        a = op1[i1++];
        b = op2[i2++];
      } else {
        b += a.length;
        a = op1[i1++];
      }
    } else if (isInsert(a) && isRetain(b)) {
      if (a.length > b) {
        insert(out, a.slice(0, b));
        a = a.slice(b);
        b = op2[i2++];
      } else if (a.length === b) {
        insert(out, a);
        a = op1[i1++];
        b = op2[i2++];
      } else {
        insert(out, a);
        b -= a.length;
        a = op1[i1++];
      }
    } else if (isRetain(a) && isDelete(b)) {
      if (a > -b) {
        del(out, -b);
        a += b;
        b = op2[i2++];
      } else if (a === -b) {
        del(out, -b);
        a = op1[i1++];
        b = op2[i2++];
      } else {
        del(out, a);
        b += a;
        a = op1[i1++];
      }
    }
  }
  return out;
}

/** One replacement in a text of `length` characters, as a change. */
export function replacement(length: number, at: number, removed: number, text: string): Op {
  const o: Op = [];
  retain(o, at);
  insert(o, text);
  del(o, removed);
  retain(o, length - at - removed);
  return o;
}

/** The host's copy of one shared file: its text, its version, and the changes since some versions ago. */
export class SharedDoc {
  version = 0;
  private history: Op[] = [];
  constructor(public text: string) {}
  /** A change made on version `base`: moved over what arrived since, applied, numbered. Null if it cannot be. */
  receive(base: number, op: Op): { op: Op; version: number } | null {
    if (!valid(op) || base > this.version || base < this.version - this.history.length) return null;
    let o = op;
    try {
      for (const h of this.history.slice(this.history.length - (this.version - base))) o = transform(o, h)[0];
      this.text = apply(this.text, o);
    } catch {
      return null;
    }
    this.history.push(o);
    if (this.history.length > 1000) this.history.splice(0, this.history.length - 1000);
    this.version++;
    return { op: o, version: this.version };
  }
}

/** One editor's side: one change in flight, the next ones merged and waiting, others' changes moved over them. */
export class ClientDoc {
  private inflight: Op | null = null;
  private waiting: Op | null = null;
  constructor(
    public text: string,
    public version: number,
    private send: (base: number, op: Op) => void,
  ) {}
  local(op: Op) {
    this.text = apply(this.text, op);
    if (!this.inflight) {
      this.inflight = op;
      this.send(this.version, op);
    } else this.waiting = this.waiting ? compose(this.waiting, op) : op;
  }
  ack(version: number) {
    this.version = version;
    this.inflight = this.waiting;
    this.waiting = null;
    if (this.inflight) this.send(this.version, this.inflight);
  }
  /** Someone else's change as the host numbered it: what to apply to the text shown here. */
  remote(op: Op, version: number): Op {
    this.version = version;
    let o = op;
    if (this.inflight) [this.inflight, o] = transform(this.inflight, o);
    if (this.waiting) [this.waiting, o] = transform(this.waiting, o);
    this.text = apply(this.text, o);
    return o;
  }
}
