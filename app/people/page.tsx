// People: everyone with an account, those waiting for access first. An admin gives or takes access here (Puja, 30-Dec-26).
import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { setAccessAction, setAdminAction } from "@/actions/people";
import { ResetPassword } from "@/components/ResetPassword";
import { FilterTable } from "@/components/FilterTable";

export const metadata: Metadata = { title: "People" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = { self: "You cannot change your own access or role.", gone: "That account is no longer there." };
const ROLE = { ADMIN: "Admin", USER: "User", ASSET: "Asset pages only" };
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export default async function PeoplePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [user, { error }] = await Promise.all([getSessionUser(), searchParams]);
  if (user?.role !== "ADMIN") return <main className="flex-1 p-4"><p className="smartsheet-state-title" role="status">Only an admin can open this page.</p></main>;
  const people = await prisma.user.findMany({ select: { id: true, name: true, email: true, role: true, active: true, createdAt: true }, orderBy: [{ active: "asc" }, { createdAt: "desc" }] });
  const waiting = people.filter(p => !p.active).length;
  return (
    <main className="flex-1 overflow-auto p-4">
      {error && <p role="alert" style={{ color: "#b91c1c" }}>{ERRORS[error] ?? "Please try again."}</p>}
      <p style={{ marginBottom: 12 }}>
        <b>{waiting}</b> without access, <b>{people.length - waiting}</b> with access. Anyone can make an account, but it shows nothing until you give access here.
        The app does not check that an email is really the person&apos;s, so ask the person before you give access.
        A forgotten password is reset here: the person signs in with the one-time password and chooses their own by clicking their name at the top right.
      </p>
      <FilterTable title="People" cols={["Name", "Email", "Role", "Account made", "Access", "Change"].map(label => ({ label, width: label === "Change" ? 520 : undefined }))}
        rows={people.map(p => {
          const text = [p.name ?? "", p.email, ROLE[p.role], day(p.createdAt), p.active ? "Has access" : "No access", ""];
          return {
            text,
            cells: [...text.slice(0, 5), p.id === user.id ? "You" : (
              <span key="change" style={{ display: "flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}><form action={setAccessAction}>
                <input type="hidden" name="id" value={p.id} />
                <button type="submit" name="access" value={p.active ? "take" : "give"} className="smartsheet-page-btn" aria-label={`${p.active ? "Remove" : "Give"} access: ${p.email}`}>{p.active ? "Remove access" : "Give access"}</button>
              </form>
              {p.active && <form action={setAdminAction}>
                <input type="hidden" name="id" value={p.id} />
                <button type="submit" name="admin" value={p.role === "ADMIN" ? "remove" : "make"} className="smartsheet-page-btn" aria-label={`${p.role === "ADMIN" ? "Remove admin" : "Make admin"}: ${p.email}`}>{p.role === "ADMIN" ? "Remove admin" : "Make admin"}</button>
              </form>}
              <ResetPassword id={p.id} email={p.email} /></span>
            )],
          };
        })} />
    </main>
  );
}
