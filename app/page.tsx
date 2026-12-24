"use client";
import { useEffect, useState, useCallback, useRef } from "react";

type User = {
  id: string;
  name: string;
  handle: string;
  type: string;
  balance_paise: number;
};
type Tx = {
  id: string;
  type: string;
  from_user_id: string | null;
  to_user_id: string;
  note: string;
  amount_paise: number;
  created_at: string;
};
type Entry = {
  id: number;
  transaction_id: string;
  user_id: string | null;
  direction: string;
  amount_paise: number;
  balance_after_paise: number;
};
type Data = {
  users: User[];
  transactions: Tx[];
  ledger: Entry[];
  audit: { ok: boolean; deposits: number; balances: number };
};
type Payment = {
  type: string;
  to: string;
  from?: string;
  amount_paise: number;
  note?: string;
};
type Intent = { key: string; payment: Payment };
const money = (p: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(
    p / 100,
  );
async function send({ key, payment }: Intent) {
  const r = await fetch("/api/wallet", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(payment),
  });
  const body = await r.json();
  return {
    ok: r.ok,
    status: r.status,
    id: body.id,
    error: body.error,
    replay: r.headers.get("Idempotency-Replayed") === "true",
  };
}
export default function Page() {
  const [data, setData] = useState<Data>(),
    [account, choose] = useState("vaibhav"),
    [mode, setMode] = useState("TRANSFER");
  const [view, setView] = useState("Transactions"),
    [amount, setAmount] = useState(""),
    [recipient, setRecipient] = useState("chai");
  const [last, setLast] = useState<Intent>(),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const sequence = useRef(0),
    locked = useRef(false);
  const refresh = useCallback(async () => {
    const n = ++sequence.current;
    const r = await fetch("/api/wallet", { cache: "no-store" });
    if (!r.ok) throw Error("Could not load wallet.");
    const d: Data = await r.json();
    if (n === sequence.current) {
      setData(d);
      setError("");
    }
    return d;
  }, []);
  useEffect(() => {
    const read = () => refresh().catch((e) => setError(e.message));
    read();
    const timer = setInterval(read, 4000);
    return () => clearInterval(timer);
  }, [refresh]);
  async function run(fn: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function submit(retry = false) {
    await run(async () => {
      const [whole, fraction = ""] = amount.split(".");
      if (!retry && !/^\d+(\.\d{1,2})?$/.test(amount))
        throw Error("Enter rupees with up to two decimal places.");
      const intent = retry
        ? last
        : {
            key: crypto.randomUUID(),
            payment: {
              type: mode,
              to: mode === "TOPUP" ? account : recipient,
              from: mode === "TRANSFER" ? account : undefined,
              amount_paise:
                Number(whole) * 100 + Number(fraction.padEnd(2, "0")),
            },
          };
      if (!intent) return;
      setLast(intent);
      const r = await send(intent);
      setMessage(
        (r.replay ? "Stored receipt replayed. " : "") +
          (r.ok ? "Payment recorded · " + r.id.slice(0, 8) : r.error),
      );
      if (r.ok) setAmount("");
    });
  }
  const user = data?.users.find((u) => u.id === account);
  const name = (id: string | null) =>
    data?.users.find((u) => u.id === id)?.name || "Bank clearing";
  async function stress() {
    await run(async () => {
      const before = await refresh();
      const start = before.users.find((u) => u.id === account)!.balance_paise;
      const intents = Array.from({ length: 20 }, () => ({
        key: crypto.randomUUID(),
        payment: {
          type: "TRANSFER",
          from: account,
          to: recipient,
          amount_paise: 10000,
          note: "Parallel payment test",
        },
      }));
      let done = 0;
      const results = await Promise.all(
        intents
          .flatMap((i) => [i, i])
          .map(async (i) => {
            const r = await send(i);
            setMessage(++done + " / 40 responses");
            return r;
          }),
      );
      const after = await refresh();
      const ids = new Set(results.filter((r) => r.ok).map((r) => r.id));
      const expected = Math.min(20, Math.floor(start / 10000));
      const pass =
        ids.size === expected &&
        results.every((r) => r.ok || r.status === 422) &&
        results.filter((r) => r.replay).length === 20 &&
        after.audit.ok &&
        after.users.find((u) => u.id === account)!.balance_paise ===
          start - expected * 10000;
      setMessage(
        (pass ? "PASS" : "FAIL") +
          " · " +
          ids.size +
          " payments · " +
          results.filter((r) => r.replay).length +
          " replays · " +
          (20 - ids.size) +
          " declined",
      );
    });
  }
  const history =
    data?.transactions.filter(
      (t) => t.from_user_id === account || t.to_user_id === account,
    ) || [];
  const related = new Set(history.map((t) => t.id));
  return (
    <main>
      <header>
        <strong className="brand">
          <i>m</i> Mintbook
        </strong>
        <span>Digital wallet</span>
      </header>
      <div className="heading">
        <div>
          <small>WORKSPACE / WALLET</small>
          <h1>Wallet overview</h1>
        </div>
        {data && (
          <label>
            Active account
            <select
              disabled={busy}
              value={account}
              onChange={(e) => {
                choose(e.target.value);
                setRecipient(
                  data.users.find((u) => u.id !== e.target.value)!.id,
                );
                setLast(undefined);
                setMessage("");
              }}
            >
              {data.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => refresh().catch((e) => setError(e.message))}>
            Retry
          </button>
        </p>
      )}
      {!user || !data ? (
        <p>Loading wallet…</p>
      ) : (
        <>
          <div className="grid gap-5 md:grid-cols-2">
            <section className="balance">
              <small>AVAILABLE BALANCE</small>
              <h2>{money(user.balance_paise)}</h2>
              <div className="owner">
                <b>{user.name}</b>
                <span>
                  {user.handle} · {user.type}
                </span>
              </div>
            </section>
            <section>
              <div className="tabs">
                {[
                  ["TRANSFER", "Pay User/Shop"],
                  ["TOPUP", "Add Money"],
                ].map(([v, l]) => (
                  <button
                    key={v}
                    aria-pressed={mode === v}
                    onClick={() => setMode(v)}
                  >
                    {l}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submit();
                }}
              >
                <div className="fields">
                  <label>
                    Amount (₹)
                    <input
                      required
                      inputMode="decimal"
                      placeholder="0.00"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                  </label>
                  {mode === "TRANSFER" && (
                    <label>
                      Recipient
                      <select
                        value={recipient}
                        onChange={(e) => setRecipient(e.target.value)}
                      >
                        {data.users
                          .filter((u) => u.id !== account)
                          .map((u) => (
                            <option value={u.id} key={u.id}>
                              {u.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                </div>
                <button className="primary" disabled={busy}>
                  {mode === "TOPUP" ? "Add demo funds" : "Send payment"} →
                </button>
              </form>
              <button
                className="link"
                disabled={!last || busy}
                onClick={() => submit(true)}
              >
                ↻ Replay last request
              </button>
            </section>
          </div>
          <aside>
            <div>
              <b>{data.audit.ok ? "✓ Ledger reconciled" : "Audit mismatch"}</b>
              <p>
                {money(data.audit.balances)} across wallets ·{" "}
                {money(data.audit.deposits)} deposited
              </p>
            </div>
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const d = await refresh();
                  setMessage(
                    d.audit.ok
                      ? "Audit passed. Every ledger pair and wallet balance reconciles."
                      : "Audit failed.",
                  );
                })
              }
            >
              Verify audit integrity
            </button>
          </aside>
          <div role="status" className="status">
            {message}
          </div>
          <section>
            <h3>Account activity</h3>
            <div className="tabs">
              {["Transactions", "Double-entry ledger"].map((v) => (
                <button
                  key={v}
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                >
                  {v}
                </button>
              ))}
            </div>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {(view === "Transactions"
                      ? ["Payment", "UTC time", "Amount", "Reference"]
                      : [
                          "Account",
                          "Entry",
                          "Amount",
                          "Balance after",
                          "Reference",
                        ]
                    ).map((v) => (
                      <th key={v}>{v}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {view === "Transactions"
                    ? history.map((t) => (
                        <tr key={t.id}>
                          <td>
                            {name(t.from_user_id)} → {name(t.to_user_id)}
                          </td>
                          <td>{t.created_at}</td>
                          <td>{money(t.amount_paise)}</td>
                          <td title={t.id}>{t.id.slice(0, 8)}</td>
                        </tr>
                      ))
                    : data.ledger
                        .filter((e) => related.has(e.transaction_id))
                        .map((e) => (
                          <tr key={e.id}>
                            <td>{name(e.user_id)}</td>
                            <td>{e.direction}</td>
                            <td>{money(e.amount_paise)}</td>
                            <td>{money(e.balance_after_paise)}</td>
                            <td>{e.transaction_id.slice(0, 8)}</td>
                          </tr>
                        ))}
                </tbody>
              </table>
            </div>
            {!history.length && <p>No activity for this wallet yet.</p>}
          </section>
          <aside>
            <div>
              <b>Stress test panel</b>
              <p>
                Send 20 × ₹100 from {user.name} to {name(recipient)}, each with
                one duplicate retry. Uses demo funds.
              </p>
            </div>
            <button disabled={busy} onClick={stress}>
              Run stress test
            </button>
          </aside>
        </>
      )}
    </main>
  );
}
