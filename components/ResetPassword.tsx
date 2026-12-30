"use client";

import { useActionState } from "react";
import { resetPasswordAction } from "@/actions/people";

/** Admin's "Reset password" on /people. The new one-time password is shown here once. */
export function ResetPassword({ id, email }: { id: string; email: string }) {
  const [result, action, busy] = useActionState(resetPasswordAction, {});
  if (result.password) return <span role="status">One-time password: <code style={{ userSelect: "all", fontWeight: 600 }}>{result.password}</code> (shown only once)</span>;
  return (
    <form action={action} onSubmit={e => { if (!window.confirm(`Reset the password of ${email}? Their present password stops working.`)) e.preventDefault(); }}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={busy} className="smartsheet-page-btn" aria-label={`Reset password: ${email}`}>{busy ? "Resetting" : "Reset password"}</button>
      {result.error && <span role="alert" style={{ color: "#b91c1c", marginLeft: 8 }}>{result.error}</span>}
    </form>
  );
}
