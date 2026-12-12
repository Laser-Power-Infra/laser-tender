import { NextResponse } from "next/server";
import { pool } from "@/lib/prisma";
import { sendAllocationReminders } from "@/lib/allocationReminder";
import { publishNotification } from "@/lib/tenderQueue";

// Triggered hourly by ofelia (infrastructure repo), same key as the other scheduler jobs (WORKER_API_KEY).
// WhatsApps each allocated person the dockets whose Status is empty (lib/allocationReminder.ts).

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
// People without a phone in tender_assignee are listed in noPhone; that alone does not fail the run.
export async function POST(request: Request) {
  if (!isAuthorized(request)) return unauthorized();
  try {
    const run = await sendAllocationReminders(pool, publishNotification);
    console.log(`[AllocationReminder] ${run.sent.length} sent, ${run.failed.length} failed, no phone: ${run.noPhone.join(", ") || "-"}`);
    return NextResponse.json({ success: run.failed.length === 0, ...run });
  } catch (err) {
    console.error("[AllocationReminder] Error:", err);
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : String(err) });
  }
}
