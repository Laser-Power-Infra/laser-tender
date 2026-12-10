// Next 16 proxy (formerly middleware.ts). ASSET users may open the Asset pages only: any other page sends them to Car maintenance, any other API answers 403.
// Every other user (and a signed-out visitor) passes through unchanged.
import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { SESSION_COOKIE } from "@/lib/authCookie";

const ASSET_ALLOWED = ["/asset", "/api/auth", "/signin"];

export async function proxy(req: NextRequest) {
  const token = await getToken({ req, cookieName: SESSION_COOKIE, secret: process.env.NEXTAUTH_SECRET });
  if (token?.role !== "ASSET") return NextResponse.next();
  const path = req.nextUrl.pathname;
  if (ASSET_ALLOWED.some(p => path === p || path.startsWith(`${p}/`))) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: "Not available to the asset role" }, { status: 403 });
  return NextResponse.redirect(new URL("/asset/cars", req.url));
}

// skip Next's own files and public files (anything with a dot: favicon.ico, logo.png...)
export const config = { matcher: ["/((?!_next/static|_next/image|.*\\..*).*)"] };
