import {
  openWallet,
  post,
  snapshot,
  createWallet,
} from "../../../lib/wallet.mjs";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
let connection: ReturnType<typeof openWallet>;
function db() {
  return (connection ??= openWallet());
}
function unavailable(error: unknown) {
  console.error(error);
  return Response.json(
    { error: "Wallet unavailable. Retry with the same key." },
    { status: 503 },
  );
}
export function GET() {
  try {
    return Response.json(snapshot(db()), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return unavailable(error);
  }
}
export async function POST(req: Request) {
  try {
    let body;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON." }, { status: 400 });
    }
    const result = post(db(), req.headers.get("Idempotency-Key"), body);
    return Response.json(result.body, {
      status: result.status,
      headers: { "Idempotency-Replayed": String("replayed" in result) },
    });
  } catch (error) {
    return unavailable(error);
  }
}

export async function PUT(req: Request) {
  try {
    let body;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON." }, { status: 400 });
    }
    const result = createWallet(db(), body);
    return Response.json(result.body, { status: result.status });
  } catch (error) {
    return unavailable(error);
  }
}
