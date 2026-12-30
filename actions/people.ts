"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { hashPassword, oneTimePassword } from "@/lib/password";

/** Give or take a person's access (User.active). Admins only; nobody can take their own, so an admin always remains. */
export async function setAccessAction(f: FormData) {
  const user = await requireUser();
  if (user.role !== "ADMIN") throw new Error("Only an admin can give access");
  const id = String(f.get("id") ?? ""), active = f.get("access") === "give";
  if (id === user.id) redirect("/people?error=self");
  const { count } = await prisma.user.updateMany({ where: { id }, data: { active } });
  console.log(`[Access] ${user.email} ${active ? "gave" : "took"} access: ${id}`);
  revalidatePath("/people");
  redirect(count ? "/people" : "/people?error=gone");
}

/** Make a person who has access an admin, or a normal user again (Puja, 30-Dec-26: management has full admin access). Admins only; never one's own role. */
export async function setAdminAction(f: FormData) {
  const user = await requireUser();
  if (user.role !== "ADMIN") throw new Error("Only an admin can make someone an admin");
  const id = String(f.get("id") ?? ""), make = f.get("admin") === "make";
  if (id === user.id) redirect("/people?error=self");
  const { count } = await prisma.user.updateMany({ where: make ? { id, active: true } : { id, role: "ADMIN" }, data: { role: make ? "ADMIN" : "USER" } });
  console.log(`[Access] ${user.email} ${make ? "made admin" : "took admin from"}: ${id}`);
  revalidatePath("/people");
  redirect(count ? "/people" : "/people?error=gone");
}

/** Give a person a random one-time password, shown once to the admin who asked (Puja, 30-Dec-26: only an admin resets a password). Never one's own: that is /password. */
export async function resetPasswordAction(_: { password?: string; error?: string }, f: FormData): Promise<{ password?: string; error?: string }> {
  const user = await requireUser();
  if (user.role !== "ADMIN") throw new Error("Only an admin can reset a password");
  const id = String(f.get("id") ?? "");
  if (id === user.id) return { error: "Change your own password by clicking your name at the top right." };
  const password = oneTimePassword();
  const { count } = await prisma.user.updateMany({ where: { id }, data: { passwordHash: await hashPassword(password) } });
  if (!count) return { error: "That account is no longer there." };
  console.log(`[Access] ${user.email} reset the password of: ${id}`);
  return { password };
}
