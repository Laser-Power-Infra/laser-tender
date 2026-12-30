"use client";

import { useActionState } from "react";
import { changePasswordAction } from "@/actions/auth";

const FIELDS = [["present", "Present password", "current-password"], ["next", "New password", "new-password"], ["again", "New password again", "new-password"]] as const;

export function ChangePassword() {
  const [result, action, busy] = useActionState(changePasswordAction, {});
  return (
    <form action={action} aria-labelledby="password-title" className="flex w-full max-w-[380px] flex-col gap-4 rounded-lg border border-line bg-white p-6" style={{ boxShadow: "0 4px 12px rgba(10, 37, 64, 0.05)" }}>
      <h1 id="password-title" className="tender-header-title">Change password</h1>
      {result.done ? <p role="status" className="m-0 text-[13px]">Your password is changed. Use the new one the next time you sign in.</p> : <>
        {FIELDS.map(([name, label, autoComplete]) => (
          <div key={name} className="tender-detail-field">
            <label htmlFor={`password-${name}`} className="tender-detail-label">{label}</label>
            <input id={`password-${name}`} name={name} type="password" required minLength={name === "present" ? undefined : 8} autoComplete={autoComplete} className="tender-detail-input" />
          </div>
        ))}
        <div role="alert" className={result.error ? "smartsheet-error-code" : undefined}>{result.error}</div>
        <button type="submit" disabled={busy} className="tender-refresh-sidebar-btn">{busy ? "Please wait..." : "Change password"}</button>
      </>}
    </form>
  );
}
