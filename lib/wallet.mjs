import Database from "better-sqlite3";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openWallet(
  path = process.env.WALLET_DB || "./data/wallet.sqlite",
) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { timeout: 10000 });
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, handle TEXT UNIQUE NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('user','merchant')),
      balance_paise INTEGER NOT NULL DEFAULT 0 CHECK(balance_paise BETWEEN 0 AND 9007199254740991),
      created_at TEXT DEFAULT CURRENT_TIMESTAMP) STRICT;
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('TOPUP','TRANSFER')),
      from_user_id TEXT REFERENCES users, to_user_id TEXT NOT NULL REFERENCES users,
      amount_paise INTEGER NOT NULL CHECK(amount_paise>0), status TEXT NOT NULL,
      idempotency_key TEXT UNIQUE NOT NULL, note TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_entries (
      id INTEGER PRIMARY KEY, transaction_id TEXT NOT NULL REFERENCES transactions, user_id TEXT REFERENCES users,
      direction TEXT NOT NULL CHECK(direction IN ('DEBIT','CREDIT')), amount_paise INTEGER NOT NULL CHECK(amount_paise>0),
      balance_after_paise INTEGER NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP) STRICT;
    CREATE TRIGGER IF NOT EXISTS immutable_update BEFORE UPDATE ON ledger_entries BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_delete BEFORE DELETE ON ledger_entries BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;
    CREATE TABLE IF NOT EXISTS idempotency_keys (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
      status_code INTEGER NOT NULL, response_body TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP) STRICT;
  `);
  db.transaction(() => {
    if (db.prepare("SELECT id FROM users LIMIT 1").get()) return;
    for (const [id, name, type, amount] of [
      ["vaibhav", "Vaibhav", "user", 500000],
      ["aarav", "Aarav", "user", 200000],
      ["priya", "Priya", "user", 150000],
      ["chai", "Chai Shop", "merchant", 0],
    ]) {
      db.prepare("INSERT INTO users(id,name,handle,type) VALUES(?,?,?,?)").run(
        id,
        name,
        "@" + id,
        type,
      );
      if (amount)
        post(db, "opening-" + id, {
          type: "TOPUP",
          to: id,
          amount_paise: amount,
          note: "Opening deposit",
        });
    }
  }).immediate();
  return db;
}

const fail = (status, error) => ({ status, body: { error } });
function execute(db, key, p) {
  if (
    !p ||
    typeof p !== "object" ||
    Array.isArray(p) ||
    Object.keys(p).some(
      (k) =>
        !["type", "from", "to", "amount_paise", "note"].includes(k) ||
        typeof p[k] === "object",
    )
  )
    return fail(400, "Invalid request body.");
  const { type, from, to, amount_paise: amount, note = "" } = p;
  if (
    !["TOPUP", "TRANSFER"].includes(type) ||
    typeof to !== "string" ||
    (type === "TRANSFER" ? typeof from !== "string" : from !== undefined) ||
    typeof note !== "string" ||
    note.length > 160
  )
    return fail(400, "Invalid payment details.");
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 10000000000)
    return fail(422, "Enter a positive amount up to ₹10 crore.");
  if (from === to) return fail(422, "Choose another recipient.");
  const lookup = db.prepare("SELECT balance_paise FROM users WHERE id=?");
  const target = lookup.get(to),
    sender = from && lookup.get(from);
  if (!target || (from !== undefined && !sender))
    return fail(404, "Account does not exist.");
  if (sender && sender.balance_paise < amount)
    return fail(422, "Insufficient funds.");
  const clearing =
    db
      .prepare(
        "SELECT balance_after_paise AS balance FROM ledger_entries WHERE user_id IS NULL ORDER BY id DESC LIMIT 1",
      )
      .get()?.balance || 0;
  if (!sender && !Number.isSafeInteger(clearing - amount))
    return fail(422, "Deposit exceeds ledger capacity.");
  const id = randomUUID();
  db.prepare(
    "INSERT INTO transactions(id,type,from_user_id,to_user_id,amount_paise,status,idempotency_key,note) VALUES(?,?,?,?,?,?,?,?)",
  ).run(id, type, from ?? null, to, amount, "COMPLETED", key, note);
  const update = db.prepare(
    "UPDATE users SET balance_paise=balance_paise+? WHERE id=?",
  );
  if (sender) update.run(-amount, from);
  update.run(amount, to);
  const entry = db.prepare(
    "INSERT INTO ledger_entries(transaction_id,user_id,direction,amount_paise,balance_after_paise) VALUES(?,?,?,?,?)",
  );
  entry.run(
    id,
    from ?? null,
    "DEBIT",
    amount,
    sender ? sender.balance_paise - amount : clearing - amount,
  );
  entry.run(id, to, "CREDIT", amount, target.balance_paise + amount);
  return { status: 201, body: { id, type, amount_paise: amount } };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}

export function post(db, key, p) {
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(key))
    return fail(400, "Provide a valid Idempotency-Key.");
  const hash = createHash("sha256")
    .update(JSON.stringify(canonical(p)))
    .digest("hex");
  return db
    .transaction(() => {
      const saved = db
        .prepare("SELECT * FROM idempotency_keys WHERE key=?")
        .get(key);
      if (saved)
        return saved.request_hash === hash
          ? {
              status: saved.status_code,
              body: JSON.parse(saved.response_body),
              replayed: true,
            }
          : fail(409, "Key already used for a different request.");
      const result = execute(db, key, p);
      db.prepare(
        "INSERT INTO idempotency_keys(key,request_hash,status_code,response_body) VALUES(?,?,?,?)",
      ).run(key, hash, result.status, JSON.stringify(result.body));
      return result;
    })
    .immediate();
}

export function snapshot(db) {
  return db.transaction(() => {
    const users = db.prepare("SELECT * FROM users ORDER BY rowid").all();
    const transactions = db
      .prepare(
        "SELECT id,type,from_user_id,to_user_id,amount_paise,note,created_at FROM transactions ORDER BY rowid DESC",
      )
      .all();
    const ledger = db
      .prepare("SELECT * FROM ledger_entries ORDER BY id DESC")
      .all();
    const deposits = transactions.reduce(
      (s, t) => s + (t.type === "TOPUP" ? t.amount_paise : 0),
      0,
    );
    const balances = users.reduce((s, u) => s + u.balance_paise, 0);
    const running = new Map(),
      pairs = new Map();
    let ok = balances === deposits;
    for (const e of [...ledger].reverse()) {
      const delta = e.direction === "CREDIT" ? e.amount_paise : -e.amount_paise;
      const next = (running.get(e.user_id) || 0) + delta;
      running.set(e.user_id, next);
      ok &&= next === e.balance_after_paise;
      const pair = pairs.get(e.transaction_id) || [];
      pair.push(e);
      pairs.set(e.transaction_id, pair);
    }
    for (const t of transactions) {
      const [d, c, ...rest] = pairs.get(t.id) || [];
      ok &&= !!(
        d &&
        c &&
        !rest.length &&
        d.direction === "DEBIT" &&
        c.direction === "CREDIT" &&
        d.user_id === t.from_user_id &&
        c.user_id === t.to_user_id &&
        d.amount_paise === t.amount_paise &&
        c.amount_paise === t.amount_paise
      );
    }
    ok &&= users.every((u) => (running.get(u.id) || 0) === u.balance_paise);
    return { users, transactions, ledger, audit: { ok, deposits, balances } };
  })();
}

export function createWallet(db, body) {
  if (!body || typeof body.name !== "string" || typeof body.handle !== "string")
    return fail(400, "Enter a name and handle.");
  const name = body.name.trim();
  const handle = body.handle.trim().replace(/^@/, "").toLowerCase();
  const type = body.type ?? "user";
  if (
    name.length < 2 ||
    name.length > 60 ||
    !/^[a-z0-9_]{3,24}$/.test(handle) ||
    !["user", "merchant"].includes(type)
  )
    return fail(
      422,
      "Use a 2–60 character name and a 3–24 character handle with letters, numbers or underscores.",
    );
  return db
    .transaction(() => {
      if (
        db
          .prepare("SELECT id FROM users WHERE handle = ? COLLATE NOCASE")
          .get("@" + handle)
      )
        return fail(409, "That handle is already taken.");
      const id = randomUUID();
      db.prepare("INSERT INTO users(id,name,handle,type) VALUES(?,?,?,?)").run(
        id,
        name,
        "@" + handle,
        type,
      );
      return {
        status: 201,
        body: { id, name, handle: "@" + handle, type, balance_paise: 0 },
      };
    })
    .immediate();
}
