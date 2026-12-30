"use server";

import { prisma } from "@/lib/prisma";
import { hashPassword, parseSignUp, verifyPassword, type SignUpInput } from "@/lib/password";
import { requireUser } from "@/lib/auth";

export async function signUp(input: SignUpInput): Promise<{ success: boolean; error?: string }> {
  try {
    const parsed = parseSignUp(input);
    if (!parsed.ok) return { success: false, error: parsed.error };
    const { name, email, password } = parsed.value;

    if (await prisma.user.findUnique({ where: { email } })) {
      return { success: false, error: "An account with this email already exists. Sign in instead." };
    }
    // shortcut: two sign-ups racing on an empty table could both become ADMIN; fix by hand if it ever happens.
    const first = (await prisma.user.count()) === 0;
    // No access until an admin gives it on /people (Puja, 30-Dec-26).
    await prisma.user.create({ data: { name, email, passwordHash: await hashPassword(password), role: first ? "ADMIN" : "USER", active: first } });
    return { success: true };
  } catch (err) {
    console.error("[SignUp] Error:", err);
    // P2002 = unique constraint: the same email was registered between the check and the insert.
    if ((err as { code?: string })?.code === "P2002") {
      return { success: false, error: "An account with this email already exists. Sign in instead." };
    }
    return { success: false, error: "Could not create the account. Please try again." };
  }
}

/** A signed-in person chooses a new password for their own account. The present one is asked for again. */
export async function changePasswordAction(_: { done?: boolean; error?: string }, f: FormData): Promise<{ done?: boolean; error?: string }> {
  const { id } = await requireUser();
  const present = String(f.get("present") ?? ""), next = String(f.get("next") ?? "");
  if (next.length < 8) return { error: "The new password must be at least 8 characters." };
  if (next !== String(f.get("again") ?? "")) return { error: "The two new passwords are not the same." };
  if (next === present) return { error: "The new password must be different from the present one." };
  const user = await prisma.user.findUnique({ where: { id }, select: { passwordHash: true } });
  if (!user || !(await verifyPassword(present, user.passwordHash))) return { error: "The present password is not right." };
  await prisma.user.update({ where: { id }, data: { passwordHash: await hashPassword(next) } });
  return { done: true };
}
