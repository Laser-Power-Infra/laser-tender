// A signed-in person changes their own password; proxy.ts asks for the sign-in. A forgotten one is reset by an admin on /people.
import type { Metadata } from "next";
import { ChangePassword } from "@/components/ChangePassword";

export const metadata: Metadata = { title: "Change password" };

export default function PasswordPage() {
  return <main className="flex flex-1 items-center justify-center overflow-y-auto px-4 py-8"><ChangePassword /></main>;
}
