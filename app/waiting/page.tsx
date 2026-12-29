// Where a signed-in person without access lands (proxy.ts); nothing of the dashboard is shown.
import type { Metadata } from "next";
import { getSignedInUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Waiting for access" };
export const dynamic = "force-dynamic";

export default async function WaitingPage() {
  const user = await getSignedInUser();
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-8">
      <div className="flex w-full max-w-[380px] flex-col gap-3 text-center">
        <h1 className="m-0 text-[18px] font-semibold text-navy">Your account has no access yet</h1>
        <p className="m-0 text-[13px] text-[#5f6368] break-words">You are signed in as {user?.email}. An admin gives access on the People page. Nothing is shown until then.</p>
        {/* A plain link, so the page is asked for again and not taken from the browser's memory. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="tender-refresh-sidebar-btn text-center no-underline">Check again</a>
      </div>
    </main>
  );
}
