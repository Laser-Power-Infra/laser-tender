import { NextResponse } from "next/server";
import { pool } from "@/lib/prisma";
import { runPriceMove } from "@/lib/priceMove";
import { istToday } from "@/lib/mailIngest";

// Triggered by ofelia (infrastructure repo), same key as the other scheduler jobs (WORKER_API_KEY).
// Reads the aluminium price (Circulars, DAILY RM RATES), closes quotations with an ERP contract, and runs the price-move rules on every covered Firm quotation.

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function isAuthorized(req: Request): boolean {
  const expected = (process.env.WORKER_API_KEY || "").trim().replace(/^"|"$/g, "");
  const auth = req.headers.get("authorization") || "";
  const provided = (auth.startsWith("Bearer ") ? auth.slice(7) : req.headers.get("x-api-key") || "").trim();
  return !!expected && !!provided && provided === expected;
}
const unauthorized = () => NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

// Credential probe: checks the key, does NOT run the job.
export async function GET(request: Request) {
  if (!isAuthorized(request)) return unauthorized();
  return NextResponse.json({ auth: "ok" });
}

// A failed run comes back as HTTP 200 with "success": false, which is what the ofelia script checks.
export async function POST(request: Request) {
  if (!isAuthorized(request)) return unauthorized();
  const client = await pool.connect();   // one connection: each quotation is its own BEGIN/COMMIT
  try {
    const res = await runPriceMove(client, istToday());
    return NextResponse.json({ success: res.errors.length === 0, ...res });
  } catch (err) {
    console.error("[PriceMove] Error:", err);
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    client.release();
  }
}
