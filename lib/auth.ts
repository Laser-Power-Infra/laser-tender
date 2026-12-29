import { getServerSession, type NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { SESSION_COOKIE, secureCookies } from "@/lib/authCookie";

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  role: "ADMIN" | "USER" | "ASSET";
  /** User.active: false = signed in but no access given yet; such a person sees only /waiting. */
  access: boolean;
}

declare module "next-auth" {
  interface Session {
    user: SessionUser;
  }
}

const googleEnabled = Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);
// HTTPS-only cookies are opt-in. The LAN server runs on plain http, where a Secure
// cookie is silently dropped by the browser and every login bounces back to /signin.
// Do not derive this from NODE_ENV or NEXTAUTH_URL; set AUTH_COOKIE_SECURE=true only
// once the app is actually served over https.

// Anyone may make an account and sign in, but sees nothing until an admin gives access on /people (Puja, 30-Dec-26).
// Google sign-in needs an account with that email first.
function findByEmail(email: string) {
  return prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
}

export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt" },
  // Errors (e.g. AccessDenied) come back to the sign-in page as ?error=...
  pages: { signIn: "/signin", error: "/signin" },
  cookies: {
    sessionToken: {
      name: SESSION_COOKIE,
      options: { httpOnly: true, sameSite: "lax", path: "/", secure: secureCookies },
    },
  },
  providers: [
    CredentialsProvider({
      name: "Email and password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email = (credentials?.email || "").trim().toLowerCase();
        const password = credentials?.password || "";
        if (!email || !password) return null;
        const user = await prisma.user.findUnique({ where: { email } });
        if (!user || !(await verifyPassword(password, user.passwordHash))) return null;
        return { id: user.id, email: user.email, name: user.name, role: user.role, access: user.active } as SessionUser;
      },
    }),
    ...(googleEnabled
      ? [
          GoogleProvider({
            clientId: process.env.AUTH_GOOGLE_ID!,
            clientSecret: process.env.AUTH_GOOGLE_SECRET!,
          }),
        ]
      : []),
  ],
  callbacks: {
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return true;
      const email = profile?.email;
      if (!email || !(profile as { email_verified?: boolean }).email_verified) return false;
      const user = await findByEmail(email);
      return Boolean(user);
    },
    async jwt({ token, user, account }) {
      if (user) {
        if (account?.provider === "google") {
          // `user` is the Google profile here; swap in our own DB identity.
          const dbUser = user.email ? await findByEmail(user.email) : null;
          if (!dbUser) return {};
          token.id = dbUser.id;
          token.role = dbUser.role;
          token.access = dbUser.active;
          token.email = dbUser.email;
          token.name = dbUser.name ?? user.name;
        } else {
          token.id = user.id;
          token.role = (user as SessionUser).role;
          token.access = (user as SessionUser).access;
        }
        return token;
      }
      // Existing session: end it once the user is removed; role and access are read fresh.
      if (token.id) {
        const dbUser = await prisma.user.findUnique({
          where: { id: token.id as string },
          select: { active: true, role: true },
        });
        if (!dbUser) return {};
        token.role = dbUser.role;
        token.access = dbUser.active;
      }
      return token;
    },
    session({ session, token }) {
      session.user = {
        id: token.id as string,
        email: token.email as string,
        name: token.name ?? null,
        role: token.role as SessionUser["role"],
        access: token.access === true,
      };
      return session;
    },
  },
};

export const isGoogleLoginEnabled = googleEnabled;
// Google only redirects back to the deployed domain (a LAN address is not allowed),
// so the sign-in page sends Google logins there. Unset = Google runs on the current address.
export const googleOrigin = process.env.AUTH_GOOGLE_ORIGIN?.replace(/\/+$/, "");

/** Whoever is signed in, with or without access. Only /waiting asks this; everything else uses getSessionUser or requireUser. */
export async function getSignedInUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  return session?.user?.id ? session.user : null;
}

/** The signed-in user who was given access; anyone else is null. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const user = await getSignedInUser();
  return user?.access ? user : null;
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new Error("Sign in required");
  return user;
}
