/** Administration cards for backups (Data tab) and email delivery (Settings tab). */
import { useState } from "react";
import { api, downloadUrl } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/app-state";
import { fmtDateTime, humanize } from "../../lib/format";
import { Badge, Button, Callout, Card, Checkbox, ErrorState, Loading, SelectInput, TextInput } from "../../components/ui";
import { useLookups } from "../../lib/app-state";

const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

interface Backups {
  backups: { name: string; size_bytes: number; created_at: string }[];
  keep: number;
  automatic: { enabled: boolean; last_run_at: string | null; last_result: string } | null;
  note: string;
}

export function BackupsCard() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<Backups>("/admin/backups");
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState<string>("");
  const create = async () => {
    setBusy(true);
    try {
      const b = await api.post<{ name: string }>("/admin/backups");
      toast.success(`Backup created: ${b.name}`);
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const saveKeep = async () => {
    try {
      await api.patch("/admin/backups/settings", { keep: Number(keep) });
      toast.success("Saved");
      setKeep("");
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Card title="Backups" actions={<Button size="sm" variant="primary" icon="download" loading={busy} onClick={create}>Back up now</Button>}>
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Loading /> : data && (
        <div className="stack">
          <Callout tone="warn" icon="alert">
            {data.note} Download the newest backup at least weekly and store it somewhere other than the server, for example CSI's Google Drive.
          </Callout>
          <p className="small muted">
            Automatic daily backup: {data.automatic?.enabled ? <Badge tone="ok" icon="check">On</Badge> : <Badge tone="warn" icon="alert">Off (Automations tab)</Badge>}
            {data.automatic?.last_run_at && <> · last run {fmtDateTime(data.automatic.last_run_at)}: {data.automatic.last_result}</>}
          </p>
          {data.backups.length ? (
            <div className="table-wrap">
              <table className="table table-stack">
                <thead><tr><th>Backup</th><th>Created</th><th>Size</th><th /></tr></thead>
                <tbody>
                  {data.backups.map((b) => (
                    <tr key={b.name}>
                      <td data-label="Backup"><code className="small">{b.name}</code> {b.name.endsWith("-auto.db") ? <Badge>Automatic</Badge> : <Badge tone="accent">Manual</Badge>}</td>
                      <td data-label="Created">{fmtDateTime(b.created_at)}</td>
                      <td data-label="Size">{kb(b.size_bytes)}</td>
                      <td><a className="btn btn-sm" href={downloadUrl(`/admin/backups/${encodeURIComponent(b.name)}/download`)}>Download</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted small">No backups yet. Click "Back up now", or wait for the daily automatic backup.</p>}
          <div className="row" style={{ alignItems: "flex-end" }}>
            <TextInput label={`Number of backups to keep (currently ${data.keep})`} type="number" min={1} max={90} value={keep} onChange={setKeep} />
            <Button onClick={saveKeep} disabled={!keep}>Save</Button>
          </div>
          <details className="small">
            <summary>How to restore a backup</summary>
            <ol>
              <li>Download the backup you want to restore.</li>
              <li>Stop the app (in Railway: remove the domain or scale to zero, so nobody is writing).</li>
              <li>Replace the database file on the volume (<code>/data/csi-workspace.db</code>) with the backup file, and delete any <code>csi-workspace.db-wal</code> / <code>-shm</code> files next to it. With the Railway CLI: <code>railway ssh</code>, then copy the file into place.</li>
              <li>Start the app again. Everything after the backup's time is lost, so check carefully before restoring.</li>
            </ol>
          </details>
        </div>
      )}
    </Card>
  );
}

interface EmailStatus {
  provider: string;
  from: string;
  configured: boolean;
  enabled: boolean;
  counts: Record<string, number>;
  recent_failures: { to_email: string; subject: string; last_error: string; attempts: number; created_at: string }[];
  how_to_configure: string;
}

export function EmailCard() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<EmailStatus>("/admin/email");
  const [busy, setBusy] = useState("");
  const toggle = async (enabled: boolean) => {
    setBusy("toggle");
    try {
      await api.patch("/admin/email", { enabled });
      toast.success(enabled ? "Email notifications switched on" : "Email notifications switched off");
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const test = async () => {
    setBusy("test");
    try {
      const r = await api.post<{ sent_to: string }>("/admin/email/test");
      toast.success(`Test email sent to ${r.sent_to}. Check your inbox (and spam folder).`);
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <Card title="Email notifications">
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Loading /> : data && (
        <div className="stack">
          {!data.configured ? (
            <Callout tone="warn" icon="info">
              Email isn't set up on the server yet, so notifications are in-app only. {data.how_to_configure}
            </Callout>
          ) : (
            <p className="small">Provider: <strong>{humanize(data.provider)}</strong> · sending from <strong>{data.from}</strong></p>
          )}
          <Checkbox
            label="Send email notifications (important items immediately, plus a daily summary)"
            checked={data.enabled}
            onChange={(v) => toggle(v)}
            hint="Each person can choose immediate, daily summary only, or no email in their profile."
          />
          <div className="row">
            <Button icon="send" onClick={test} loading={busy === "test"} disabled={!data.configured}>Send me a test email</Button>
            {Object.keys(data.counts).length > 0 && (
              <span className="small muted">Outbox: {Object.entries(data.counts).map(([k, v]) => `${v} ${k}`).join(" · ")}</span>
            )}
          </div>
          {data.recent_failures.length > 0 && (
            <Callout tone="danger" icon="alert">
              <strong>Recent delivery problems</strong>
              <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {data.recent_failures.map((f, i) => <li key={i}>{f.to_email}: {f.last_error} ({f.attempts} attempt{f.attempts === 1 ? "" : "s"})</li>)}
              </ul>
            </Callout>
          )}
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ sign-ups
interface Pending { id: string; name: string; email: string; job_title: string; signup_status: string; email_verified_at: string | null; created_at: string }

export function PendingSignupsCard() {
  const toast = useToast();
  const { lookups, reload: reloadLookups } = useLookups();
  const { data, error, reload } = useApi<Pending[]>("/admin/signups");
  const roles = useApi<{ roles: { key: string; name: string }[]; default_role: string }>("/admin/signup-settings");
  const [choice, setChoice] = useState<Record<string, { role: string; team: string }>>({});
  const [busy, setBusy] = useState("");
  if (error || !data || data.length === 0) return null; // nothing waiting → no card
  const roleOptions = (roles.data?.roles ?? [{ key: "employee", name: "Employee" }]).map((r) => ({ value: r.key, label: r.name }));
  const act = async (p: Pending, action: "approve" | "reject") => {
    setBusy(p.id + action);
    const c = choice[p.id] ?? { role: roles.data?.default_role ?? "employee", team: "" };
    try {
      await api.post(`/admin/signups/${p.id}/${action}`, action === "approve" ? { role_key: c.role, team_id: c.team || null } : {});
      toast.success(action === "approve" ? `${p.name} can now sign in` : `Request from ${p.name} rejected`);
      reload();
      reloadLookups();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <Card title={`Accounts waiting for approval (${data.length})`}>
      <div className="list">
        {data.map((p) => {
          const c = choice[p.id] ?? { role: roles.data?.default_role ?? "employee", team: "" };
          const waitingEmail = p.signup_status === "pending_verification";
          return (
            <div className="list-item" key={p.id} style={{ flexWrap: "wrap" }}>
              <div style={{ minWidth: 220, flex: 1 }}>
                <div className="title">{p.name}</div>
                <div className="meta">
                  <span>{p.email}</span>
                  {p.job_title && <span>{p.job_title}</span>}
                  <span>Requested {fmtDateTime(p.created_at)}</span>
                  {waitingEmail ? <Badge tone="warn" icon="clock">Hasn't confirmed email yet</Badge> : p.email_verified_at ? <Badge tone="ok" icon="check">Email confirmed</Badge> : null}
                </div>
              </div>
              <div className="row" style={{ alignItems: "flex-end" }}>
                <SelectInput label="Role" value={c.role} onChange={(v) => setChoice({ ...choice, [p.id]: { ...c, role: v } })} options={roleOptions} />
                <SelectInput label="Team" value={c.team} onChange={(v) => setChoice({ ...choice, [p.id]: { ...c, team: v } })} placeholder="No team" options={(lookups?.teams ?? []).map((t) => ({ value: t.id, label: t.name }))} />
                <div className="field">
                  <div className="row">
                    <Button variant="primary" icon="check" loading={busy === p.id + "approve"} onClick={() => act(p, "approve")}>Approve</Button>
                    <Button variant="ghost" loading={busy === p.id + "reject"} onClick={() => act(p, "reject")}>Reject</Button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

interface SignupSettings { mode: "off" | "instant" | "approval" | "verified"; domains: string[]; defaultRole: string; emailConfigured: boolean; roles: { key: string; name: string }[] }

export function SignupSettingsCard() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<SignupSettings>("/admin/signup-settings");
  const [form, setForm] = useState<{ mode: string; domains: string; role: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const f = form ?? (data ? { mode: data.mode, domains: data.domains.join(", "), role: data.defaultRole } : null);
  const save = async () => {
    if (!f) return;
    setBusy(true);
    setFieldErr({});
    try {
      await api.patch("/admin/signup-settings", { mode: f.mode, allowed_domains: f.domains.split(/[\s,]+/).map((d) => d.replace(/^@/, "").trim()).filter(Boolean), default_role: f.role });
      toast.success("Sign-up settings saved");
      setForm(null);
      reload();
    } catch (e) {
      const x = e as { message: string; fields?: Record<string, string> };
      setFieldErr(x.fields ?? {});
      toast.error(x.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Sign-up" footer={<Button variant="primary" loading={busy} onClick={save} disabled={!f}>Save sign-up settings</Button>}>
      {error ? <ErrorState error={error} onRetry={reload} /> : loading || !f || !data ? <Loading /> : (
        <div className="stack">
          <p className="small muted">Let CSI staff create their own account from the sign-in page. Only addresses on the domains below can sign up.</p>
          <SelectInput
            label="Who can create an account"
            value={f.mode}
            onChange={(v) => setForm({ ...f, mode: v })}
            options={[
              { value: "instant", label: "Staff with a work email can sign in straight away" },
              { value: "approval", label: "Staff with a work email; an administrator approves each account" },
              { value: "verified", label: "Staff with a work email; approved automatically once they confirm their email" },
              { value: "off", label: "Nobody; administrators create all accounts" },
            ]}
          />
          {f.mode === "verified" && !data.emailConfigured && <Callout tone="warn" icon="alert">Automatic approval needs email to be set up first (see Email notifications below).</Callout>}
          <TextInput label="Allowed email domains" value={f.domains} onChange={(v) => setForm({ ...f, domains: v })} error={fieldErr.allowed_domains} hint="For example: changescienceteam.com. Separate several with commas." />
          <SelectInput label="Role given to new accounts" value={f.role} onChange={(v) => setForm({ ...f, role: v })} options={data.roles.filter((r) => r.key !== "admin").map((r) => ({ value: r.key, label: r.name }))} hint="Administrators can change the role when approving." />
          {!data.emailConfigured && <p className="tiny muted">Email isn't set up, so new accounts are approved by an administrator without an email check, and "Forgot password" tells people to ask an administrator.</p>}
        </div>
      )}
    </Card>
  );
}
