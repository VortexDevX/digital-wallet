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
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState(""),
    [newHandle, setNewHandle] = useState(""),
    [newType, setNewType] = useState("user");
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
  const [toast, setToast] = useState<{
    text: string;
    kind: string;
    id: number;
  }>();
  const notify = useCallback((text: string, kind = "success") => {
    setToast({ text, kind, id: Date.now() });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  const lastLoadError = useRef("");
  const sequence = useRef(0),
    locked = useRef(false);
  const refresh = useCallback(async () => {
    const n = ++sequence.current;
    const r = await fetch("/api/wallet", { cache: "no-store" });
    if (!r.ok)
      throw Error("Wallet temporarily unavailable. Please retry shortly.");
    const d: Data = await r.json();
    if (n === sequence.current) {
      setData(d);
      setError("");
      lastLoadError.current = "";
    }
    return d;
  }, []);
  useEffect(() => {
    const read = () =>
      refresh().catch((e) => {
        setError(e.message);
        if (lastLoadError.current !== e.message) notify(e.message, "error");
        lastLoadError.current = e.message;
      });
    read();
    const timer = setInterval(read, 4000);
    return () => clearInterval(timer);
  }, [refresh, notify]);
  async function run(fn: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      notify(e instanceof Error ? e.message : "Request failed.", "error");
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
      notify(
        (r.replay ? "Stored receipt replayed. " : "") +
          (r.ok ? "Payment recorded · " + r.id.slice(0, 8) : r.error),
        r.ok ? "success" : "error",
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
      notify(
        (pass ? "PASS" : "FAIL") +
          " · " +
          ids.size +
          " payments · " +
          results.filter((r) => r.replay).length +
          " replays · " +
          (20 - ids.size) +
          " declined",
        pass ? "success" : "error",
      );
    });
  }
  const history =
    data?.transactions.filter(
      (t) => t.from_user_id === account || t.to_user_id === account,
    ) || [];
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(history.length / 10));
  const currentPage = Math.min(page, pageCount);
  const visibleHistory = history.slice(
    (currentPage - 1) * 10,
    currentPage * 10,
  );
  const related = new Set(visibleHistory.map((t) => t.id));
  return (
    <main>
      {toast && (
        <div
          key={toast.id}
          className={"toast " + toast.kind}
          role={toast.kind === "error" ? "alert" : "status"}
        >
          <span className="toast-icon" aria-hidden="true">
            {toast.kind === "error" ? "!" : "✓"}
          </span>
          <div>
            <b>{toast.kind === "error" ? "Action needed" : "All set"}</b>
            <p>{toast.text}</p>
          </div>
          <button
            aria-label="Dismiss notification"
            onClick={() => setToast(undefined)}
          >
            ×
          </button>
          <div className="toast-timer" />
        </div>
      )}
      <header>
        <strong className="brand">
          <img src="/icon.png" width="36" height="36" alt="" /> Mintbook
        </strong>
        <div className="nav-actions">
          <button
            disabled={busy}
            onClick={() => setCreating(!creating)}
            aria-expanded={creating}
          >
            + New wallet
          </button>
          <button
            disabled={busy || !user}
            onClick={stress}
            title={
              user
                ? "20 × ₹100 from " +
                  user.name +
                  " to " +
                  name(recipient) +
                  ", with duplicate retries. Uses demo funds."
                : "Load a wallet to run the test"
            }
          >
            Run stress test
          </button>
        </div>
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
                setPage(1);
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
      {creating && (
        <section className="new-wallet">
          <h3>Create a wallet</h3>
          <p>Start at ₹0. Add demo funds after creating your wallet.</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const r = await fetch("/api/wallet", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    name: newName,
                    handle: newHandle,
                    type: newType,
                  }),
                });
                const result = await r.json();
                if (!r.ok) throw Error(result.error);
                await refresh();
                choose(result.id);
                setPage(1);
                setLast(undefined);
                setAmount("");
                setMode("TOPUP");
                setCreating(false);
                setNewName("");
                setNewHandle("");
                notify("Wallet created. Add funds to get started.");
              });
            }}
          >
            <div className="fields">
              <label>
                Name
                <input
                  autoFocus
                  required
                  minLength={2}
                  maxLength={60}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
              </label>
              <label>
                Handle
                <input
                  required
                  placeholder="e.g. kavya"
                  pattern="@?[a-zA-Z0-9_]{3,24}"
                  value={newHandle}
                  onChange={(e) => setNewHandle(e.target.value)}
                />
              </label>
              <label>
                Wallet type
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value)}
                >
                  <option value="user">Personal</option>
                  <option value="merchant">Merchant</option>
                </select>
              </label>
            </div>
            <button className="primary" disabled={busy}>
              Create wallet
            </button>
            <button
              className="link"
              type="button"
              onClick={() => setCreating(false)}
            >
              Cancel
            </button>
          </form>
        </section>
      )}
      {error && (
        <div className="connection-error">
          {error}{" "}
          <button
            onClick={() => refresh().catch((e) => notify(e.message, "error"))}
          >
            Retry
          </button>
        </div>
      )}
      {!user || !data ? (
        <section className="loading-state">
          <h3>
            {error ? "Wallet connection interrupted" : "Opening your wallet…"}
          </h3>
          <p>
            {error
              ? "Your balances will appear when the connection is restored."
              : "Loading balances and recent activity."}
          </p>
        </section>
      ) : (
        <>
          <div className="wallet-workspace">
            <div className="wallet-controls">
              <div className="money-controls">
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
                  <b>
                    {data.audit.ok ? "✓ Ledger reconciled" : "Audit mismatch"}
                  </b>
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
                      notify(
                        d.audit.ok
                          ? "Audit passed. Every ledger pair and wallet balance reconciles."
                          : "Audit failed.",
                        d.audit.ok ? "success" : "error",
                      );
                    })
                  }
                >
                  Verify audit integrity
                </button>
              </aside>
              <div role="status" className="status">
                {busy ? message || "Processing request…" : ""}
              </div>
            </div>
            <section className="activity-panel">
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
                      ? visibleHistory.map((t) => (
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
              {history.length > 0 && (
                <nav className="pagination" aria-label="Payment history pages">
                  <span>
                    {(currentPage - 1) * 10 + 1}–
                    {Math.min(currentPage * 10, history.length)} of{" "}
                    {history.length} payments
                  </span>
                  <div>
                    <button
                      disabled={currentPage === 1}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      Previous
                    </button>
                    <span aria-live="polite">
                      Page {currentPage} of {pageCount}
                    </span>
                    <button
                      disabled={currentPage === pageCount}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next
                    </button>
                  </div>
                </nav>
              )}
              {!history.length && <p>No activity for this wallet yet.</p>}
            </section>
          </div>
        </>
      )}
    </main>
  );
}
