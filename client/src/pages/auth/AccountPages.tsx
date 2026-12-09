/** Public account pages: create an account, confirm email, forgot password, choose a new password. */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { authGet, authPost } from "../../lib/api";
import { Button, Callout, FormError, Loading, TextInput } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { AuthShell } from "./AuthShell";

interface SignupConfig { enabled: boolean; openForTesting?: boolean; mode: string; domains: string[]; emailVerification: boolean; passwordReset: boolean }
type Err = { message: string; fields?: Record<string, string> };

function Done({ icon = "checkCircle", title, children }: { icon?: string; title: string; children: React.ReactNode }) {
  return (
    <div className="stack" role="status">
      <Icon name={icon} size={36} />
      <h1>{title}</h1>
      <div className="muted">{children}</div>
      <Link to="/login" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>Back to sign in</Link>
    </div>
  );
}

export function SignupPage() {
  const [cfg, setCfg] = useState<SignupConfig | null>(null);
  const [f, setF] = useState({ name: "", email: "", job_title: "", password: "", confirm: "" });
  const [err, setErr] = useState<Err | null>(null);
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState<"verify_email" | "await_approval" | "sign_in" | null>(null);
  useEffect(() => {
    authGet<SignupConfig>("/signup-config").then(setCfg).catch(() => setCfg({ enabled: false, mode: "off", domains: [], emailVerification: false, passwordReset: false }));
  }, []);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const fields: Record<string, string> = {};
    if (f.name.trim().length < 2) fields.name = "Enter your full name.";
    if (!/^\S+@\S+\.\S+$/.test(f.email)) fields.email = "Enter a valid email address.";
    if (f.password !== f.confirm) fields.confirm = "Passwords don't match.";
    if (Object.keys(fields).length) return setErr({ message: "Please check the highlighted fields.", fields });
    setBusy(true);
    try {
      const r = await authPost<{ next: "verify_email" | "await_approval" | "sign_in" }>("/signup", { name: f.name, email: f.email, job_title: f.job_title, password: f.password });
      setNext(r.next);
    } catch (e2) {
      setErr(e2 as Err);
    } finally {
      setBusy(false);
    }
  };
  if (!cfg) return <AuthShell><Loading /></AuthShell>;
  if (next === "verify_email")
    return (
      <AuthShell>
        <Done icon="send" title="Check your email">
          <p>We've sent a confirmation link to <strong>{f.email}</strong>. Click it to finish creating your account. The link works for 24 hours.</p>
          <p className="small">{cfg.mode === "verified" ? "Once confirmed, you can sign in straight away." : "Once confirmed, an administrator will approve your account."} Can't find it? Check your spam folder.</p>
        </Done>
      </AuthShell>
    );
  if (next === "sign_in")
    return (
      <AuthShell>
        <Done title="Your account is ready">
          <p>Thanks, {f.name.split(" ")[0]}. You can sign in now with <strong>{f.email}</strong> and the password you chose.</p>
        </Done>
      </AuthShell>
    );
  if (next === "await_approval")
    return (
      <AuthShell>
        <Done title="Request sent">
          <p>Thanks, {f.name.split(" ")[0]}. Your account has been created and is <strong>waiting for an administrator to approve it</strong>.</p>
          <p className="small">You'll be able to sign in with <strong>{f.email}</strong> and the password you chose once it's approved.</p>
        </Done>
      </AuthShell>
    );
  if (!cfg.enabled)
    return (
      <AuthShell>
        <Done icon="lock" title="Sign-up isn't available">
          <p>New accounts are created by a CSI Workspace administrator. Please ask them to set one up for you.</p>
        </Done>
      </AuthShell>
    );
  const anyEmail = !!cfg.openForTesting;
  const domains = cfg.domains.map((d) => "@" + d).join(" or ");
  const emailTyped = f.email.includes("@") && f.email.split("@")[1].includes(".");
  const emailOk = anyEmail || cfg.domains.includes(f.email.trim().toLowerCase().split("@")[1] ?? "");
  const checks = [
    { ok: f.password.length >= 10, label: "At least 10 characters" },
    { ok: /[A-Za-z]/.test(f.password), label: "Contains a letter" },
    { ok: /[0-9]/.test(f.password), label: "Contains a number" },
    { ok: !!f.confirm && f.password === f.confirm, label: "Both passwords match" },
  ];
  const steps = [
    "Fill in your details below and click Create account.",
    ...(cfg.emailVerification && !anyEmail ? ["Open the email we send you and click the link to confirm your address."] : []),
    anyEmail || cfg.mode === "verified" ? "That's it: sign in straight away." : "An administrator approves your account (you'll be told when to sign in).",
  ];
  return (
    <AuthShell>
      <h1 className="mb-1">Create your account</h1>
      <p className="muted mb-2">{anyEmail ? "Sign-up is open to any email address while we test the system." : `For CSI staff, using your work email (${domains}).`}</p>
      <div className="callout tone-accent mb-3">
        <strong className="small">What happens next</strong>
        <ol className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          {steps.map((st) => <li key={st}>{st}</li>)}
        </ol>
      </div>
      <FormError message={err?.message} />
      <form onSubmit={submit} noValidate>
        <TextInput label="Full name" autoComplete="name" value={f.name} onChange={set("name")} error={err?.fields?.name} required placeholder="e.g. Thandeka Zulu" />
        <TextInput
          label={anyEmail ? "Email" : "Work email"}
          type="email"
          autoComplete="email"
          value={f.email}
          onChange={set("email")}
          required
          placeholder={anyEmail ? "you@example.com" : `name${cfg.domains[0] ? "@" + cfg.domains[0] : "@your-organisation"}`}
          error={err?.fields?.email || (emailTyped && !emailOk ? `This needs to be your CSI work email (ending in ${domains}).` : undefined)}
          hint={anyEmail ? undefined : emailTyped && emailOk ? "✓ That's a CSI work email." : `Must end in ${domains}`}
        />
        <TextInput label="Job title (optional)" autoComplete="organization-title" value={f.job_title} onChange={set("job_title")} placeholder="e.g. Programme Coordinator" />
        <TextInput label="Password" type="password" autoComplete="new-password" value={f.password} onChange={set("password")} error={err?.fields?.password} required />
        <TextInput label="Confirm password" type="password" autoComplete="new-password" value={f.confirm} onChange={set("confirm")} error={err?.fields?.confirm} required />
        <ul className="small" aria-live="polite" style={{ listStyle: "none", padding: 0, margin: "-4px 0 14px" }}>
          {checks.map((c) => (
            <li key={c.label} className="row" style={{ gap: 6, color: c.ok ? "var(--ok)" : "var(--text-3)" }}>
              <Icon name={c.ok ? "checkCircle" : "circle"} size={14} />
              <span>{c.label}</span>
              <span className="sr-only">{c.ok ? "(done)" : "(not yet)"}</span>
            </li>
          ))}
        </ul>
        <Button type="submit" variant="primary" loading={busy} style={{ width: "100%" }}>Create account</Button>
      </form>
      <p className="mt-3 small" style={{ textAlign: "center" }}>Already have an account? <Link to="/login" className="strong">Sign in</Link></p>
    </AuthShell>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const [state, setState] = useState<{ status?: string; error?: string } | null>(null);
  useEffect(() => {
    const token = params.get("token") ?? "";
    authPost<{ status: string }>("/verify-email", { token })
      .then((r) => setState({ status: r.status }))
      .catch((e) => setState({ error: (e as Error).message }));
  }, [params]);
  return (
    <AuthShell>
      {!state ? <Loading label="Confirming your email…" /> : state.error ? (
        <Done icon="alertCircle" title="That link didn't work"><p>{state.error}</p></Done>
      ) : state.status === "approved" ? (
        <Done title="Email confirmed"><p>Your account is ready. Sign in with your email and password.</p></Done>
      ) : (
        <Done title="Email confirmed"><p>Thanks. Your account is now <strong>waiting for an administrator to approve it</strong>. You'll be able to sign in once it's approved.</p></Done>
      )}
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [err, setErr] = useState<Err | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ emailEnabled: boolean } | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      setDone(await authPost<{ emailEnabled: boolean }>("/forgot-password", { email }));
    } catch (e2) {
      setErr(e2 as Err);
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <AuthShell>
        {done.emailEnabled ? (
          <Done icon="send" title="Check your email"><p>If <strong>{email}</strong> has a CSI Workspace account, we've sent a link to choose a new password. It works for 1 hour.</p></Done>
        ) : (
          <Done icon="info" title="Ask an administrator"><p>Password reset by email isn't set up yet. Please ask a CSI Workspace administrator to reset your password. They'll give you a temporary one.</p></Done>
        )}
      </AuthShell>
    );
  return (
    <AuthShell>
      <h1 className="mb-1">Forgot your password?</h1>
      <p className="muted mb-3">Enter your work email and we'll send you a link to choose a new one.</p>
      <FormError message={err?.message} />
      <form onSubmit={submit} noValidate>
        <TextInput label="Work email" type="email" autoComplete="email" value={email} onChange={setEmail} error={err?.fields?.email} required />
        <Button type="submit" variant="primary" loading={busy} style={{ width: "100%" }}>Send reset link</Button>
      </form>
      <p className="mt-3 small" style={{ textAlign: "center" }}><Link to="/login">Back to sign in</Link></p>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState<Err | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (pw !== confirm) return setErr({ message: "Passwords don't match.", fields: { confirm: "Passwords don't match." } });
    setBusy(true);
    try {
      await authPost("/reset-password", { token: params.get("token") ?? "", password: pw });
      setDone(true);
    } catch (e2) {
      setErr(e2 as Err);
    } finally {
      setBusy(false);
    }
  };
  if (done) return <AuthShell><Done title="Password changed"><p>You can now sign in with your new password. For safety, you've been signed out on other devices.</p></Done></AuthShell>;
  return (
    <AuthShell>
      <h1 className="mb-1">Choose a new password</h1>
      <p className="muted mb-3">At least 10 characters, with letters and numbers.</p>
      <FormError message={err?.message} />
      <form onSubmit={submit} noValidate>
        <TextInput label="New password" type="password" autoComplete="new-password" value={pw} onChange={setPw} error={err?.fields?.password} required />
        <TextInput label="Confirm new password" type="password" autoComplete="new-password" value={confirm} onChange={setConfirm} error={err?.fields?.confirm} required />
        <Button type="submit" variant="primary" loading={busy} style={{ width: "100%" }}>Save new password</Button>
      </form>
      {!params.get("token") && <div className="mt-2"><Callout tone="warn" icon="alert">This page needs the link from your reset email.</Callout></div>}
    </AuthShell>
  );
}
