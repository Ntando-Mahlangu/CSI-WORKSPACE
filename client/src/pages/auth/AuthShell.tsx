import type React from "react";
import { LogoMark } from "../../components/Logo";

/** Two-panel layout shared by the sign-in, sign-up and password pages. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-page">
      <aside className="auth-aside">
        <div className="auth-art" aria-hidden />
        <div className="row">
          <span className="brand-mark"><LogoMark size={34} /></span>
          <strong style={{ color: "#fff" }}>CSI Workspace</strong>
        </div>
        <div>
          <h1>One connected workspace for knowledge, people, projects and execution.</h1>
          <p className="mt-2">Connect what CSI knows, what CSI plans, what CSI does, and what CSI learns.</p>
        </div>
        <p className="tiny">Change Science Institute</p>
      </aside>
      <main className="auth-main">
        <div className="auth-card">{children}</div>
      </main>
    </div>
  );
}
