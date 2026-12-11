import { NextResponse } from "next/server";
import { pool } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/gtp/docket?docket=ENQ-22389-25-26
// For the Laser GTP tool (AUTO GTP): the attachments of the enquiry mails linked to one docket. Read-only.
// Only Laser mails (and mails with no group-company address on them): other group companies' mail is never returned.
// Needs the WORKER_API_KEY, like /api/costing/refresh. The files themselves are in Google Drive and are
// served by the Match Emails portal, so each file names that portal's route (`app: "EMAILS"`).
const authorized = (req: Request): boolean => {
  const expected = (process.env.WORKER_API_KEY || "").trim().replace(/^"|"$/g, "");
  const auth = req.headers.get("authorization") || "";
  const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : req.headers.get("x-api-key")?.trim();
  return Boolean(expected && given && given === expected);
};

const split = (s: string | null) => (s ?? "").split(",").map((v) => v.trim()).filter(Boolean);

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const docket = (new URL(request.url).searchParams.get("docket") ?? "").trim();
  if (!/^[A-Za-z0-9/_ -]{3,60}$/.test(docket)) return NextResponse.json({ error: "Invalid docket" }, { status: 400 });

  try {
    const { rows } = await pool.query<{ thread_id: string; subject: string | null; attach_names: string | null; attach_links: string | null }>(
      `SELECT thread_id, subject, attach_names, attach_links FROM enquiry_mail
       WHERE replace(docket_no, ' ', '') = replace($1, ' ', '')
         AND (company IS NULL OR company IN ('Laser', 'Outsider'))
       ORDER BY mail_date ASC NULLS LAST LIMIT 100`,
      [docket],
    );
    const files = rows.flatMap((row) => {
      const names = split(row.attach_names);
      return split(row.attach_links).flatMap((link, i) => {
        const id = (link.match(/\/d\/([A-Za-z0-9_-]{10,})/) ?? link.match(/[?&]id=([A-Za-z0-9_-]{10,})/))?.[1];
        return id
          ? [{ name: names[i] ?? `attachment-${i + 1}`, path: `/api/drive-file/${id}`, app: "EMAILS", thread_id: row.thread_id, subject: row.subject }]
          : [];
      });
    });
    return NextResponse.json({ docket, mails: rows.length, files });
  } catch (err) {
    console.error("[GtpDocket] DB lookup failed:", err);
    return NextResponse.json({ error: "Database lookup failed" }, { status: 500 });
  }
}
