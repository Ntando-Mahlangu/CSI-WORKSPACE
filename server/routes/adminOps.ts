/**
 * Administration: backups and email delivery.
 */
import { Router } from "express";
import { z } from "zod";
import { h, parse, badRequest, notFound } from "../lib/http.js";
import { currentUser, requirePerm } from "../lib/context.js";
import { audit, getSetting, setSetting } from "../lib/events.js";
import { backupDir, backupPath, createBackup, listBackups } from "../backup.js";
import { deliver, emailReady, undeliverable } from "../email.js";

export const adminOpsRouter = Router();

// ---------------------------------------------------------------- backups (admin.data)
adminOpsRouter.get(
  "/backups",
  h((req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.data");
    const db = req.ctx.db;
    const rule = db.get<{ enabled: number; last_run_at: string | null; last_result: string }>("SELECT enabled, last_run_at, last_result FROM automation_rules WHERE key = 'daily_backup'");
    res.json({
      backups: listBackups(db),
      keep: getSetting(db, "backup.keep", 14),
      location: backupDir(db),
      automatic: rule ? { enabled: !!rule.enabled, last_run_at: rule.last_run_at, last_result: rule.last_result } : null,
      note: "Backups are kept on the server's own disk. They protect against mistakes and corruption, not against losing the server — download a copy regularly and keep it somewhere safe.",
    });
  }),
);

adminOpsRouter.post(
  "/backups",
  h((req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.data");
    const db = req.ctx.db;
    if (db.file === ":memory:" && !process.env.BACKUP_DIR) throw badRequest("This server runs an in-memory database; there is nothing to back up.");
    const b = createBackup(db, "manual");
    audit(db, req, "data.backup_create", null, { name: b.name, size: b.size_bytes });
    res.status(201).json(b);
  }),
);

adminOpsRouter.get(
  "/backups/:name/download",
  h((req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.data");
    const p = backupPath(req.ctx.db, req.params.name);
    if (!p) throw notFound("Backup not found.");
    audit(req.ctx.db, req, "data.backup_download", null, { name: req.params.name });
    res.setHeader("Content-Type", "application/vnd.sqlite3");
    res.setHeader("Content-Disposition", `attachment; filename="${req.params.name}"`);
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(p);
  }),
);

adminOpsRouter.patch(
  "/backups/settings",
  h((req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.data");
    const b = parse(z.object({ keep: z.number().int().min(1).max(90) }), req.body);
    setSetting(req.ctx.db, "backup.keep", b.keep, u.id);
    audit(req.ctx.db, req, "settings.update", null, { "backup.keep": b.keep });
    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------------- email (admin.settings)
adminOpsRouter.get(
  "/email",
  h((req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.settings");
    const db = req.ctx.db;
    const c = req.ctx.config;
    const counts = Object.fromEntries(db.all<{ status: string; n: number }>("SELECT status, COUNT(*) n FROM email_outbox GROUP BY status").map((r) => [r.status, r.n]));
    res.json({
      provider: c.email.provider,
      from: c.email.from,
      configured: emailReady(c),
      enabled: getSetting(db, "notifications.email_enabled", false),
      counts,
      recent_failures: db.all("SELECT to_email, subject, last_error, attempts, created_at FROM email_outbox WHERE status = 'failed' OR (status = 'pending' AND attempts > 0) ORDER BY created_at DESC LIMIT 10"),
      how_to_configure: "Set EMAIL_PROVIDER (resend or postmark), EMAIL_API_KEY and EMAIL_FROM on the server, then switch email on here.",
    });
  }),
);

adminOpsRouter.patch(
  "/email",
  h((req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.settings");
    const b = parse(z.object({ enabled: z.boolean() }), req.body);
    if (b.enabled && !emailReady(req.ctx.config)) throw badRequest("Email can't be switched on until EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM are set on the server.");
    setSetting(req.ctx.db, "notifications.email_enabled", b.enabled, u.id);
    audit(req.ctx.db, req, "integration.email", null, { enabled: b.enabled });
    res.json({ ok: true, enabled: b.enabled });
  }),
);

adminOpsRouter.post(
  "/email/test",
  h(async (req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.settings");
    const c = req.ctx.config;
    if (!emailReady(c)) throw badRequest("Email is not configured on the server yet.");
    if (undeliverable(u.email)) throw badRequest(`Your address (${u.email}) is on a test domain and can't receive email.`);
    const r = await deliver(c, {
      to: u.email,
      subject: "CSI Workspace test email",
      text: `This is a test from CSI Workspace. If you can read this, email notifications are working.\n\n${c.publicUrl}`,
      html: `<p>This is a test from <strong>CSI Workspace</strong>. If you can read this, email notifications are working.</p><p><a href="${c.publicUrl}">${c.publicUrl}</a></p>`,
    });
    audit(req.ctx.db, req, "integration.email_test", null, { ok: r.ok, error: r.error ?? "" });
    if (!r.ok) throw badRequest(`The email provider refused the message: ${r.error}`);
    res.json({ ok: true, sent_to: u.email });
  }),
);
