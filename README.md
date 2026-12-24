# Mintbook · Digital Wallet

A demo wallet for sending rupees between people and shops. Switch accounts to see both sides of a payment. Bank top-ups simulate incoming money. The app never contacts a real bank.

## Run locally

Use Node.js 24 LTS and npm. From the repository root:

```sh
npm install
npm run dev
```

Open http://localhost:3000. The first wallet request creates `data/wallet.sqlite` and seeds Vaibhav (₹5,000), Aarav (₹2,000), Priya (₹1,500) and Chai Shop (₹0). Every opening deposit has a receipt and two ledger entries. Optional: copy `.env.example` to `.env.local` to change the database path.

```sh
npm test
npm run build
npm start
```

Tests use an isolated temporary database and five worker threads with separate connections. They race duplicate requests, 25 debits against a ₹500 wallet and transfers in both directions. The production server requires a writable, persistent volume shared by threads on one host. Vercel's ephemeral function filesystem cannot provide this durability. Use a persistent Node host for this SQLite version.

## Deploy to Render

If runtime logs show `EACCES: permission denied, mkdir '/var/data'`, attach a persistent disk at `/var/data` to match `WALLET_DB`. For a temporary assessment demo without a disk, set `WALLET_DB=./data/wallet.sqlite`. That demo storage resets on redeploys and restarts.

In Render, choose **New → Blueprint**, connect this repository and review the paid Starter service and 1 GB disk before applying. The root `render.yaml` selects Node 24.13.0, tests and builds the app, then starts Next.js on Render's assigned port.

One instance owns `/var/data/wallet.sqlite`. Its WAL files stay on the same disk. To check persistence, record a demo payment, restart the service and verify the reference still appears and the audit passes.

## Try the demo

Choose **+ New wallet** to create a personal or merchant account. Names accept 2–60 characters. Handles accept 3–24 letters, digits or underscores and are normalized to lowercase. New wallets start at ₹0 and become the active account immediately. Use Add Money to fund them. The API accepts account creation through `PUT /api/wallet` with `name`, `handle` and `type`, returning 409 for an existing handle.

Pay Chai Shop ₹100 as Vaibhav. Replay the last request and check that the reference and balance stay the same. Switch to Chai Shop to see the credit. On desktop, payment controls sit beside the activity table. Both history views show 10 payments per page, with the debit and credit entries together in the ledger view. Balances refresh after a write and every four seconds. Verify audit integrity checks the entire database in one read snapshot.

The **Run stress test** button in the top navigation really moves demo money. It sends 20 distinct ₹100 payments to the displayed recipient and repeats each key once. With ₹500 available, expect five successful payments, fifteen declines and twenty replays. Run it without unrelated transfers from the selected account for a comparable before/after measurement. Success and error notifications appear for three seconds with an expiry bar.

## Architecture and HTTP contract

`app/page.tsx` handles account selection, wallet creation, forms, polling, paginated history and the stress run. `app/api/wallet/route.ts` exposes same-origin GET snapshot, POST payment and PUT wallet creation endpoints. `lib/wallet.mjs` owns schema creation, seeds, wallet creation, payment posting and reconciliation. The service is plain JavaScript so the Node test runner can exercise the same code as Next.js directly.

POST to `/api/wallet` with JSON and an `Idempotency-Key` header. Use a new UUID for each intended payment and reuse it when retrying. Example transfer:

```json
{
  "type": "TRANSFER",
  "from": "vaibhav",
  "to": "chai",
  "amount_paise": 10000,
  "note": "Tea for the team"
}
```

For a deposit, use `TOPUP` and omit `from`. Monetary values are integer paise. The client splits decimal input into rupees and paise before sending it. The API rejects malformed input (400), unknown accounts (404), key reuse with a changed payload (409), and invalid amounts, self-payments or insufficient funds (422).

A write takes SQLite's immediate transaction lock before looking up the request key. The service hashes the sorted payload, checks funds, changes balances, appends two entries and saves the HTTP receipt in the same commit. A matching retry returns the original body and status with `Idempotency-Replayed: true`. Business declines are also remembered. A lock timeout returns 503 and can be retried with the same key.

The bank clearing leg has a null wallet ID and a running negative balance. Each deposit increases the sum of wallet balances while each transfer preserves it. Reconciliation verifies deposit totals, both legs of each transaction, running ledger balances and each wallet's closing balance. SQLite triggers prevent ledger edits and deletes. WAL allows snapshot readers while writes serialize.

## Design Note

For 10 million users and a peak of 2,000 payments per second:

- Start with PostgreSQL, then partition by account ID using Citus when benchmarks justify it. Co-locate an account and its entries. Use distributed atomic commits for cross-shard transfers.
- Lock both wallet rows with ordered `SELECT ... FOR UPDATE` by account ID. Check funds after acquiring both locks, then post both legs in one transaction. Bound and retry contention failures.
- Cache completed receipts in Redis. Keep the unique idempotency key, payload hash and response in the authoritative database transaction so cache loss cannot repeat a payment.
- Keep immutable double-entry postings in integer paise. Assign each payment a stable reference and correct mistakes through linked reversal entries.
- Publish committed events through a transactional outbox to Kafka. Notifications and analytics consume events asynchronously and deduplicate by event ID.
- Reconcile daily from a consistent cutoff. Compare ledger legs, cached balances, bank clearing and bank statements. Route discrepancies to review and retain the reconciliation report.

With more time I would add server-side history pagination, scope reads to an authenticated wallet, validate real bank settlement callbacks, and benchmark hot merchant accounts. The current pagination limits displayed rows while the snapshot API sends the full history. The demo lets reviewers act as any account.
