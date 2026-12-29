import type { ReactNode } from "react";

/** What happened after a form was sent. Errors interrupt a screen reader, good news doesn't. */
export function FormNote({ kind, children }: { kind: "ok" | "err"; children: ReactNode }) {
  const c = kind === "ok" ? "success" : "danger";
  return (
    <div
      role={kind === "ok" ? "status" : "alert"}
      style={{
        marginTop: 14,
        padding: "10px 14px",
        borderRadius: 8,
        fontSize: 15,
        fontWeight: 500,
        background: `var(--${c}-bg)`,
        border: `1px solid var(--${c}-border)`,
        color: `var(--${c})`,
      }}
    >
      {children}
    </div>
  );
}
