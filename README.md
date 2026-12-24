# Mintbook · Digital Wallet

A demo wallet with atomic payments, replay-safe requests and a double-entry audit trail. Top-ups simulate bank deposits.

![Mintbook wallet dashboard](public/dashboard.png)

## Run locally

Requires Node.js 24 and npm.

```sh
npm install
npm run dev
```

Open http://localhost:3000. The first request creates `data/wallet.sqlite` and seeds Vaibhav (₹5,000), Aarav (₹2,000), Priya (₹1,500) and Chai Shop (₹0). Set `WALLET_DB` in `.env.local` to use another path. See `.env.example`.

```sh
npm test
npm run build
npm start
```

The tests use independent SQLite connections to check duplicate keys, 25 concurrent debits from ₹500, and simultaneous transfers in both directions.

## Try the demo

Switch accounts in the top-right selector. Create a personal or merchant wallet with **+ New wallet**, then use **Add Money** to fund it. Pay another account, click **Replay last request**, and check that its balance and payment reference stay the same. **Double-entry ledger** shows both sides of each payment. History displays 10 payments per page.

**Run stress test** sends 20 distinct ₹100 payments and retries each key once. It moves demo money. **Verify audit integrity** checks the full ledger and wallet balances.

## How it works

- `app/page.tsx` provides the dashboard, forms, history and stress test.
- `app/api/wallet/route.ts` handles `GET` snapshots, `PUT` wallet creation and `POST` payments.
- `lib/wallet.mjs` owns SQLite setup, payment rules, receipts and reconciliation.

The client sends integer paise and a new `Idempotency-Key` for each intended payment. SQLite's immediate transaction serializes writers before checking funds. The balance changes, two ledger entries and saved response commit together. Retrying the same payload and key returns that response with `Idempotency-Replayed: true`. Reusing the key for a different payload returns 409.

A top-up debits bank clearing and credits the wallet. The audit checks both entries of every transaction, reconstructs running balances and compares total wallet balances with total deposits. Input errors return 400 or 422, missing accounts return 404 and a reused key with changed data returns 409.

Example payment to `POST /api/wallet` with an `Idempotency-Key` header:

```json
{"type":"TRANSFER","from":"vaibhav","to":"chai","amount_paise":10000,"note":"Tea"}
```

For a top-up, use `TOPUP` and omit `from`.

## Deploy to Render

`render.yaml` configures one Node 24 web instance and a persistent disk mounted at `/var/data`. It sets `WALLET_DB=/var/data/wallet.sqlite` and uses Render's assigned port. Create the service from **New → Blueprint** and review the paid Starter plan and 1 GB disk.

If logs show `EACCES: permission denied, mkdir '/var/data'`, attach the disk at that mount path. For a temporary demo without a disk, set `WALLET_DB=./data/wallet.sqlite`. Data on that path resets when Render replaces the instance.

## Design Note

For 10 million users and a peak of 2,000 payments per second:

- Start with PostgreSQL, then partition by account ID using Citus when benchmarks justify it. Co-locate an account and its entries. Use distributed atomic commits for cross-shard transfers.
- Lock both wallet rows with ordered `SELECT ... FOR UPDATE` by account ID. Check funds after acquiring both locks, then post both legs in one transaction. Bound and retry contention failures.
- Cache completed receipts in Redis. Keep the unique idempotency key, payload hash and response in the authoritative database transaction so cache loss cannot repeat a payment.
- Keep immutable double-entry postings in integer paise. Assign each payment a stable reference and correct mistakes through linked reversal entries.
- Publish committed events through a transactional outbox to Kafka. Notifications and analytics consume events asynchronously and deduplicate by event ID.
- Reconcile daily from a consistent cutoff. Compare ledger legs, cached balances, bank clearing and bank statements. Route discrepancies to review and retain the reconciliation report.

With more time I would paginate history on the server, add authentication, validate bank settlement callbacks and benchmark busy merchant accounts. The current API returns full history, and the demo lets reviewers act as any account.
