// Next 16 proxy (formerly middleware.ts). ASSET users may open the Asset pages only: any other page sends them to Car maintenance, any other API answers 403.
// Every page and API needs a sign-in and access given by an admin on /people (User.active, read on every request, so giving
// or taking access works at once; without it only /waiting opens), except OPEN: the sign-in pages, the health check, and routes that check their own key.
import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { SESSION_COOKIE } from "@/lib/authCookie";
import { prisma } from "@/lib/prisma";

const OPEN = ["/signin", "/signup", "/api/auth", "/api/health", "/api/scheduler", "/api/gtp", "/api/costing/refresh", "/api/costing/parsed", "/api/users/reset-password"];
const under = (path: string, list: string[]) => list.some(p => path === p || path.startsWith(`${p}/`));

const ASSET_ALLOWED = ["/asset", "/api/auth", "/signin"];

export async function proxy(req: NextRequest) {
  const token = await getToken({ req, cookieName: SESSION_COOKIE, secret: process.env.NEXTAUTH_SECRET });
  const path = req.nextUrl.pathname;
  if (under(path, OPEN)) return NextResponse.next();
  // An API call or a server action: there is no page to send back to.
  const noPage = path.startsWith("/api/") || (req.method !== "GET" && req.method !== "HEAD");
  // A session that was ended keeps a cookie without an id: that is signed out too.
  const user = token?.id ? await prisma.user.findUnique({ where: { id: String(token.id) }, select: { active: true, role: true } }) : null;
  if (!user) {
    if (noPage) return NextResponse.json({ error: "Please sign in" }, { status: 401 });
    const signin = new URL("/signin", req.url);
    signin.searchParams.set("callbackUrl", path + req.nextUrl.search);
    return NextResponse.redirect(signin);
  }
  if (path === "/waiting") return user.active ? NextResponse.redirect(new URL("/", req.url)) : NextResponse.next();
  if (!user.active) {
    if (noPage) return NextResponse.json({ error: "Your account has no access yet" }, { status: 403 });
    return NextResponse.redirect(new URL("/waiting", req.url));
  }
  if (user.role !== "ASSET" || under(path, ASSET_ALLOWED)) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: "Not available to the asset role" }, { status: 403 });
  return NextResponse.redirect(new URL("/asset/cars", req.url));
}

// Skip Next's own files and images. Never by "has a dot": a docket or run id in the address may hold one. The second entry keeps every API checked.
export const config = { matcher: ["/((?!_next/static|_next/image|.*\\.(?:ico|png|jpg|jpeg|svg|webp)$).*)", "/api/:path*"] };
