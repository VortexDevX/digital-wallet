import test from "node:test";
import assert from "node:assert/strict";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWallet, post, snapshot } from "../lib/wallet.mjs";

const transfer = (from, to, amount_paise) => ({
  type: "TRANSFER",
  from,
  to,
  amount_paise,
});
if (!isMainThread) {
  const { path, requests, gate } = workerData;
  const db = openWallet(path);
  const signal = new Int32Array(gate);
  parentPort.postMessage("ready");
  Atomics.wait(signal, 0, 0);
  try {
    parentPort.postMessage(requests.map(([key, p]) => post(db, key, p)));
  } finally {
    db.close();
  }
}
async function race(path, requests) {
  const gate = new SharedArrayBuffer(4);
  let ready = 0;
  const groups = Array.from({ length: 5 }, (_, i) =>
    requests.filter((_, j) => j % 5 === i),
  );
  const jobs = groups.map(
    (batch) =>
      new Promise((resolve, reject) => {
        const w = new Worker(new URL(import.meta.url), {
          workerData: { path, requests: batch, gate },
        });
        w.on("error", reject);
        w.on("message", (msg) => {
          if (msg !== "ready") return resolve(msg);
          if (++ready === groups.length) {
            const signal = new Int32Array(gate);
            Atomics.store(signal, 0, 1);
            Atomics.notify(signal, 0);
          }
        });
      }),
  );
  return (await Promise.all(jobs)).flat();
}
if (isMainThread)
  test("Independent writers preserve balances, receipts and ledger pairs", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "wallet-test-")),
      path = join(dir, "test.sqlite"),
      db = openWallet(path);
    t.after(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await t.test(
      "duplicate retries commit once and changed payload conflicts",
      async () => {
        const p = transfer("aarav", "priya", 100);
        const results = await race(
          path,
          Array.from({ length: 10 }, () => ["repeat", p]),
        );
        assert.equal(results.filter((r) => !r.replayed).length, 1);
        assert.equal(new Set(results.map((r) => r.body.id)).size, 1);
        assert.ok(results.every((r) => r.status === 201));
        assert.equal(
          post(db, "repeat", { ...p, amount_paise: 101 }).status,
          409,
        );
        assert.equal(
          snapshot(db).transactions.filter((t) => t.type === "TRANSFER").length,
          1,
        );
      },
    );
    await t.test(
      "25 debits of ₹100 from ₹500 succeed exactly five times",
      async () => {
        post(db, "fund-shop", {
          type: "TOPUP",
          to: "chai",
          amount_paise: 50000,
        });
        const p = transfer("chai", "priya", 10000);
        const results = await race(
          path,
          Array.from({ length: 25 }, (_, i) => ["debit-" + i, p]),
        );
        assert.equal(results.filter((r) => r.status === 201).length, 5);
        assert.equal(results.filter((r) => r.status === 422).length, 20);
        const state = snapshot(db);
        assert.equal(state.users.find((u) => u.id === "chai").balance_paise, 0);
        assert.equal(state.audit.ok, true);
      },
    );
    await t.test(
      "opposing transfers conserve each balance and reconcile",
      async () => {
        const before = snapshot(db);
        const results = await race(
          path,
          Array.from({ length: 40 }, (_, i) => [
            "opposing-" + i,
            i % 2
              ? transfer("aarav", "priya", 1000)
              : transfer("priya", "aarav", 1000),
          ]),
        );
        assert.ok(results.every((r) => r.status === 201));
        const after = snapshot(db);
        assert.deepEqual(after.users, before.users);
        assert.equal(after.ledger.length - before.ledger.length, 80);
        assert.equal(after.audit.ok, true);
      },
    );
  });
