// The session cookie name, shared by lib/auth.ts and proxy.ts (kept apart so the proxy does not load Prisma).
// HTTPS-only cookies are opt-in: see the note in lib/auth.ts.
export const secureCookies = process.env.AUTH_COOKIE_SECURE === "true";
export const SESSION_COOKIE = `${secureCookies ? "__Secure-" : ""}laser-tender.session-token`;
