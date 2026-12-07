/** Administration cards for backups (Data tab) and email delivery (Settings tab). */
import { useState } from "react";
import { api, downloadUrl } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/app-state";
import { fmtDateTime, humanize } from "../../lib/format";
import { Badge, Button, Callout, Card, Checkbox, ErrorState, Loading, TextInput } from "../../components/ui";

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
