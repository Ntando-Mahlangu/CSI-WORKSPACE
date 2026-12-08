/**
 * Email notifications.
 *
 * Flow: notify() → (hook) queueNotificationEmail() → email_outbox → sender loop → provider API.
 * - Provider: Resend or Postmark over HTTPS (EMAIL_PROVIDER, EMAIL_API_KEY, EMAIL_FROM). No SMTP
 *   dependency. With no provider configured nothing is queued and the app works in-app only.
 * - Administrators switch email on in Administration → Settings (setting notifications.email_enabled).
 * - People choose in their profile: "immediate" (important items at once + daily digest),
 *   "digest" (daily digest only) or "off". Muted notification types are never emailed.
 * - Addresses on reserved test domains (.example, .test, .invalid, .localhost) are never emailed.
 */
import type { Db } from "./db/index.js";
import type { AppConfig, AppContext } from "./lib/context.js";
import { newId, nowIso, addDays } from "./lib/ids.js";
import { getSetting, setNotifyHook, orgToday, type NotificationCreated } from "./lib/events.js";

/** Notification types important enough to email at once (others go to the daily digest). */
export const IMMEDIATE_TYPES = new Set([
  "task_assigned",
  "task_suggested",
  "review_requested",
  "changes_requested",
  "decision_required",
  "report_review",
  "knowledge_review",
  "deliverable_submitted",
  "risk_identified",
  "signup_request",
  "system",
]);

export type EmailPref = "immediate" | "digest" | "off";

const configs = new WeakMap<Db, AppConfig>();

export function emailReady(c: AppConfig): boolean {
  return c.email.provider !== "none" && !!c.email.apiKey && !!c.email.from;
}

export function emailEnabled(db: Db): boolean {
  const c = configs.get(db);
  return !!c && emailReady(c) && getSetting<boolean>(db, "notifications.email_enabled", false) === true;
}

export function userEmailPref(preferences: string | Record<string, unknown> | null | undefined): EmailPref {
  let p: Record<string, unknown> = {};
  if (typeof preferences === "string") {
    try {
      p = JSON.parse(preferences || "{}");
    } catch {
      p = {};
    }
  } else if (preferences) p = preferences;
  const v = p.emailNotifications;
  return v === "digest" || v === "off" ? v : "immediate";
}

export const undeliverable = (email: string) => /\.(example|test|invalid|localhost)$/i.test(email.trim());

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function absolute(c: AppConfig, link: string) {
  if (!link) return c.publicUrl;
  if (/^https?:\/\//.test(link)) return link;
  return c.publicUrl.replace(/\/$/, "") + (link.startsWith("/") ? link : `/${link}`);
}

function layout(c: AppConfig, heading: string, bodyHtml: string, orgName: string) {
  return `<!doctype html><html><body style="margin:0;background:#f7f6f3;font-family:Segoe UI,Arial,sans-serif;color:#1b2230">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:560px;background:#fff;border:1px solid #e2dfd8;border-radius:10px" cellpadding="0" cellspacing="0">
<tr><td style="background:#232326;color:#fff;padding:14px 20px;border-radius:10px 10px 0 0;font-weight:600">CSI Workspace</td></tr>
<tr><td style="height:3px;background:linear-gradient(90deg,#f2642f,#f7b33b,#e3457c,#9a2fd6,#2f76ff)"></td></tr>
<tr><td style="padding:20px"><h1 style="font-size:18px;margin:0 0 12px">${esc(heading)}</h1>${bodyHtml}
<p style="margin:20px 0 0"><a href="${esc(c.publicUrl)}" style="background:#2f62e8;color:#fff;padding:9px 16px;border-radius:8px;text-decoration:none;display:inline-block">Open CSI Workspace</a></p></td></tr>
<tr><td style="padding:12px 20px;border-top:1px solid #e2dfd8;font-size:12px;color:#6b7385">${esc(orgName)} · You can change which emails you receive in CSI Workspace under Profile &amp; preferences.</td></tr>
</table></td></tr></table></body></html>`;
}

function enqueue(db: Db, row: { user_id: string | null; to_email: string; subject: string; body_text: string; body_html: string; kind: string; dedupe_key?: string | null }) {
  const now = nowIso();
  const r = db.run(
    `INSERT OR IGNORE INTO email_outbox (id, user_id, to_email, subject, body_text, body_html, kind, dedupe_key, status, next_attempt_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    newId("eml"),
    row.user_id,
    row.to_email,
    row.subject.slice(0, 200),
    row.body_text,
    row.body_html,
    row.kind,
    row.dedupe_key ?? null,
    undeliverable(row.to_email) ? "skipped" : "pending",
    now,
    now,
  );
  return Number(r.changes) > 0;
}

/** Called for every new in-app notification (via the notify hook). */
export function queueNotificationEmail(db: Db, n: NotificationCreated): boolean {
  if (!IMMEDIATE_TYPES.has(n.type) || !emailEnabled(db)) return false;
  const c = configs.get(db)!;
  const u = db.get<{ email: string; preferences: string; active: number }>("SELECT email, preferences, active FROM users WHERE id = ?", n.user_id);
  if (!u || !u.active || userEmailPref(u.preferences) !== "immediate") return false;
  const orgName = getSetting(db, "org.name", "Change Science Institute");
  const url = absolute(c, n.link);
  const text = `${n.title}\n${n.body ? `\n${n.body}\n` : ""}\nOpen: ${url}\n\n— CSI Workspace`;
  const html = layout(c, n.title, `${n.body ? `<p style="margin:0 0 12px;color:#4a5263">${esc(n.body)}</p>` : ""}<p style="margin:0"><a href="${esc(url)}">View in CSI Workspace</a></p>`, orgName);
  const ok = enqueue(db, { user_id: n.user_id, to_email: u.email, subject: n.title, body_text: text, body_html: html, kind: "immediate", dedupe_key: `ntf:${n.id}` });
  if (ok) db.run("UPDATE notifications SET emailed_at = ? WHERE id = ?", nowIso(), n.id);
  return ok;
}

function orgHour(db: Db): number {
  const tz = getSetting(db, "org.timezone", "Africa/Johannesburg");
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(new Date())) % 24;
  } catch {
    return new Date().getUTCHours();
  }
}

/**
 * Daily digest: one email per person with unread notifications from the last day that were not
 * already emailed, plus what is due today/overdue. Sent once per day, from 06:00 organisation time.
 */
export function queueDigests(db: Db, opts: { ignoreHour?: boolean } = {}): { queued: number; detail: string } {
  if (!emailEnabled(db)) return { queued: 0, detail: "Email is not configured or not switched on" };
  if (!opts.ignoreHour && orgHour(db) < 6) return { queued: 0, detail: "Waiting until 06:00 organisation time" };
  const c = configs.get(db)!;
  const today = orgToday(db);
  const since = `${addDays(today, -1)}T00:00:00.000Z`;
  const orgName = getSetting(db, "org.name", "Change Science Institute");
  let queued = 0;
  for (const u of db.all<{ id: string; name: string; email: string; preferences: string }>("SELECT id, name, email, preferences FROM users WHERE active = 1")) {
    if (userEmailPref(u.preferences) === "off") continue;
    const items = db.all<{ id: string; title: string; link: string }>(
      "SELECT id, title, link FROM notifications WHERE user_id = ? AND read_at IS NULL AND archived_at IS NULL AND emailed_at IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 25",
      u.id,
      since,
    );
    const due = db.get<{ today: number; overdue: number }>(
      "SELECT SUM(due_date = ?) AS today, SUM(due_date < ?) AS overdue FROM tasks WHERE assignee_id = ? AND status IN ('todo','in_progress','blocked','awaiting_review')",
      today,
      today,
      u.id,
    )!;
    const dueToday = due.today ?? 0;
    const overdue = due.overdue ?? 0;
    if (!items.length && !dueToday && !overdue) continue;
    const first = u.name.split(" ")[0];
    const lines = items.map((i) => `• ${i.title}\n  ${absolute(c, i.link)}`);
    const summary = [dueToday ? `${dueToday} task(s) due today` : "", overdue ? `${overdue} overdue` : ""].filter(Boolean).join(" · ");
    const text = `Good morning ${first},\n\n${summary ? summary + "\n\n" : ""}${lines.length ? "New since yesterday:\n" + lines.join("\n") + "\n\n" : ""}Open CSI Workspace: ${c.publicUrl}\n`;
    const html = layout(
      c,
      `Your CSI Workspace summary`,
      `<p style="margin:0 0 12px">Good morning ${esc(first)},</p>${summary ? `<p style="margin:0 0 12px;font-weight:600">${esc(summary)}</p>` : ""}${
        items.length
          ? `<p style="margin:0 0 6px;color:#4a5263">New since yesterday:</p><ul style="margin:0;padding-left:18px">${items.map((i) => `<li style="margin-bottom:6px"><a href="${esc(absolute(c, i.link))}">${esc(i.title)}</a></li>`).join("")}</ul>`
          : ""
      }`,
      orgName,
    );
    if (enqueue(db, { user_id: u.id, to_email: u.email, subject: `CSI Workspace — ${summary || `${items.length} update(s)`}`, body_text: text, body_html: html, kind: "digest", dedupe_key: `digest:${today}` })) {
      queued++;
      if (items.length) db.run(`UPDATE notifications SET emailed_at = ? WHERE id IN (${items.map(() => "?").join(",")})`, nowIso(), ...items.map((i) => i.id));
    }
  }
  return { queued, detail: `${queued} digest email(s) queued` };
}

/** Send a one-off account email (verification, password reset, approval) right away. */
export async function sendTransactional(
  c: AppConfig,
  orgName: string,
  to: string,
  subject: string,
  paragraphs: string[],
  button?: { label: string; url: string },
): Promise<DeliveryResult> {
  if (!emailReady(c)) return { ok: false, error: "Email is not configured" };
  if (undeliverable(to)) return { ok: false, error: "Test-domain address" };
  const body =
    paragraphs.map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join("") +
    (button ? `<p style="margin:16px 0"><a href="${esc(button.url)}" style="background:#2f62e8;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block">${esc(button.label)}</a></p><p style="font-size:12px;color:#6b7385;margin:0">Or paste this link into your browser: ${esc(button.url)}</p>` : "");
  const text = paragraphs.join("\n\n") + (button ? `\n\n${button.label}: ${button.url}` : "") + "\n\n— CSI Workspace";
  return deliver(c, { to, subject, text, html: layout(c, subject, body, orgName) });
}

// ------------------------------------------------------------------ delivery
export interface DeliveryResult {
  ok: boolean;
  error?: string;
}

export async function deliver(c: AppConfig, msg: { to: string; subject: string; text: string; html: string }): Promise<DeliveryResult> {
  const base = process.env.EMAIL_API_BASE_URL; // tests only
  try {
    let res: Response;
    if (c.email.provider === "resend") {
      res = await fetch(`${base ?? "https://api.resend.com"}/emails`, {
        method: "POST",
        headers: { authorization: `Bearer ${c.email.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: c.email.from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
      });
    } else if (c.email.provider === "postmark") {
      res = await fetch(`${base ?? "https://api.postmarkapp.com"}/email`, {
        method: "POST",
        headers: { "X-Postmark-Server-Token": c.email.apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ From: c.email.from, To: msg.to, Subject: msg.subject, TextBody: msg.text, HtmlBody: msg.html, MessageStream: "outbound" }),
      });
    } else return { ok: false, error: "No email provider configured" };
    if (res.ok) return { ok: true };
    const body = (await res.text()).slice(0, 300);
    return { ok: false, error: `${c.email.provider} responded ${res.status}: ${body}` };
  } catch (e) {
    return { ok: false, error: `Could not reach ${c.email.provider}: ${(e as Error).message}` };
  }
}

/** Send up to `limit` due emails from the outbox. Retries with backoff; gives up after 6 attempts. */
export async function sendPending(ctx: AppContext, limit = 20): Promise<{ sent: number; failed: number }> {
  const { db, config } = ctx;
  if (!emailReady(config)) return { sent: 0, failed: 0 };
  const rows = db.all<{ id: string; to_email: string; subject: string; body_text: string; body_html: string; attempts: number }>(
    "SELECT id, to_email, subject, body_text, body_html, attempts FROM email_outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at LIMIT ?",
    nowIso(),
    limit,
  );
  let sent = 0;
  let failed = 0;
  for (const r of rows) {
    const res = await deliver(config, { to: r.to_email, subject: r.subject, text: r.body_text, html: r.body_html });
    if (res.ok) {
      db.run("UPDATE email_outbox SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = '' WHERE id = ?", nowIso(), r.id);
      sent++;
    } else {
      const attempts = r.attempts + 1;
      const give = attempts >= 6;
      const next = new Date(Date.now() + Math.min(2 ** attempts, 120) * 60000).toISOString();
      db.run("UPDATE email_outbox SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?", give ? "failed" : "pending", attempts, res.error ?? "", next, r.id);
      failed++;
      console.warn(`[email] delivery to ${r.to_email} failed (attempt ${attempts}): ${res.error}`);
    }
  }
  // keep the outbox bounded
  db.run("DELETE FROM email_outbox WHERE status IN ('sent','skipped') AND created_at < ?", new Date(Date.now() - 30 * 86400000).toISOString());
  return { sent, failed };
}

export function registerEmail(ctx: AppContext) {
  configs.set(ctx.db, ctx.config);
  setNotifyHook((db, n) => {
    try {
      queueNotificationEmail(db, n);
    } catch (e) {
      console.error("[email] could not queue notification email", e);
    }
  });
}

let timer: NodeJS.Timeout | null = null;
export function startEmailSender(ctx: AppContext) {
  if (ctx.config.env === "test" || timer || !emailReady(ctx.config)) return;
  let running = false;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await sendPending(ctx);
    } catch (e) {
      console.error("[email] sender failed", e);
    } finally {
      running = false;
    }
  }, 60_000);
  timer.unref();
}
