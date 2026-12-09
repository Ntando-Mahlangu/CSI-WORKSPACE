/**
 * Self-service accounts: sign-up, email confirmation, administrator approval and password reset.
 *
 * Rules (configurable in Administration → Settings → Sign-up):
 *   - Only email addresses on the allowed domains (e.g. changescienceteam.com) can sign up.
 *   - mode "approval": an administrator approves every new account (works without email).
 *   - mode "verified": accounts are approved automatically once the person confirms their email
 *     (needs email configured).
 *   - mode "off": no self sign-up; administrators create accounts.
 * Responses never reveal whether an email address already has an account.
 */
import crypto from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import type { Db } from "../db/index.js";
import type { AppContext } from "../lib/context.js";
import { currentUser, requirePerm } from "../lib/context.js";
import { h, parse, badRequest, notFound, HttpError } from "../lib/http.js";
import { newId, nowIso } from "../lib/ids.js";
import { audit, getSetting, notify, setSetting } from "../lib/events.js";
import { hashPassword, loginThrottle, passwordProblems } from "../lib/auth.js";
import { emailReady, sendTransactional } from "../email.js";

export type SignupMode = "off" | "approval" | "verified";

/**
 * TEMPORARY — testing period. While on, anyone can create an account with any email and sign in
 * straight away (no domain check, no approval). On by default in production; set
 * SIGNUP_OPEN_FOR_TESTING=0 (or delete this block) to bring the normal rules back.
 */
export const openForTesting = () =>
  process.env.SIGNUP_OPEN_FOR_TESTING ? process.env.SIGNUP_OPEN_FOR_TESTING === "1" : process.env.NODE_ENV === "production";

export function signupSettings(db: Db) {
  const mode = getSetting<SignupMode>(db, "signup.mode", "approval");
  let domains = getSetting<string[]>(db, "signup.allowed_domains", []);
  if (!domains.length && process.env.SIGNUP_ALLOWED_DOMAINS) domains = process.env.SIGNUP_ALLOWED_DOMAINS.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
  return { mode, domains, defaultRole: getSetting<string>(db, "signup.default_role", "employee") };
}

/** Sign-up is open only with at least one allowed domain and a mode other than off. */
export function signupOpen(db: Db) {
  if (openForTesting()) return true;
  const s = signupSettings(db);
  return s.mode !== "off" && s.domains.length > 0;
}

export const domainOf = (email: string) => email.trim().toLowerCase().split("@")[1] ?? "";
export function domainAllowed(db: Db, email: string) {
  if (openForTesting()) return true;
  return signupSettings(db).domains.includes(domainOf(email));
}

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

function issueToken(db: Db, userId: string, purpose: "verify_email" | "reset_password", hours: number): string {
  const token = crypto.randomBytes(32).toString("base64url");
  db.run("UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL", nowIso(), userId, purpose); // only the newest link works
  db.insert("auth_tokens", { id: hash(token), user_id: userId, purpose, expires_at: new Date(Date.now() + hours * 3600000).toISOString(), created_at: nowIso() });
  return token;
}

function consumeToken(db: Db, token: string, purpose: string): string | null {
  const row = db.get<{ user_id: string; expires_at: string; used_at: string | null }>("SELECT user_id, expires_at, used_at FROM auth_tokens WHERE id = ? AND purpose = ?", hash(token), purpose);
  if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) return null;
  db.run("UPDATE auth_tokens SET used_at = ? WHERE id = ?", nowIso(), hash(token));
  return row.user_id;
}

const orgName = (db: Db) => getSetting(db, "org.name", "Change Science Institute");
const link = (ctx: AppContext, path: string) => `${ctx.config.publicUrl.replace(/\/$/, "")}${path}`;

function notifyApprovers(db: Db, user: { id: string; name: string; email: string }) {
  const approvers = db.all<{ id: string }>(
    `SELECT u.id FROM users u JOIN roles r ON r.key = u.role_key WHERE u.active = 1 AND r.permissions LIKE '%"admin.users"%'`,
  );
  for (const a of approvers)
    notify(db, { userId: a.id, type: "signup_request", title: `New account to approve: ${user.name} (${user.email})`, link: "/admin/users?pending=1", dedupeKey: `signup:${user.id}` });
}

async function sendVerification(ctx: AppContext, u: { id: string; name: string; email: string }) {
  const token = issueToken(ctx.db, u.id, "verify_email", 24);
  const r = await sendTransactional(ctx.config, orgName(ctx.db), u.email, "Confirm your email for CSI Workspace", [
    `Hi ${u.name.split(" ")[0]},`,
    "Please confirm your email address to finish creating your CSI Workspace account. The link works for 24 hours.",
    "If you didn't sign up, you can ignore this email.",
  ], { label: "Confirm my email", url: link(ctx, `/verify-email?token=${token}`) });
  if (!r.ok) console.warn(`[signup] verification email to ${u.email} failed: ${r.error}`);
  return r.ok;
}

/** After the email is confirmed (or confirmed by Google): approve automatically or queue for an administrator. */
function afterVerified(ctx: AppContext, req: Request | null, userId: string): "approved" | "pending_approval" {
  const db = ctx.db;
  const u = db.get<{ id: string; name: string; email: string }>("SELECT id, name, email FROM users WHERE id = ?", userId)!;
  const auto = signupSettings(db).mode === "verified";
  db.update("users", userId, { email_verified_at: nowIso(), signup_status: auto ? "approved" : "pending_approval", active: auto ? 1 : 0, updated_at: nowIso() });
  audit(db, req, auto ? "user.signup_auto_approved" : "user.signup_verified", { type: "user", id: userId }, {}, { id: userId, email: u.email });
  if (!auto) notifyApprovers(db, u);
  return auto ? "approved" : "pending_approval";
}

/** Create a self-registered account (used by the sign-up form and by Google sign-in). */
export function createSignupAccount(ctx: AppContext, req: Request | null, input: { name: string; email: string; job_title?: string; passwordHash: string | null; emailVerified: boolean }) {
  const db = ctx.db;
  const s = signupSettings(db);
  const role = db.get("SELECT 1 FROM roles WHERE key = ?", s.defaultRole) ? s.defaultRole : "employee";
  const id = newId("usr");
  const now = nowIso();
  const testing = openForTesting();
  const needsEmail = !testing && !input.emailVerified && emailReady(ctx.config);
  db.insert("users", {
    id, name: input.name, email: input.email, role_key: role, job_title: input.job_title ?? "", password_hash: input.passwordHash,
    auth_provider: input.passwordHash ? "local" : "google", active: 0, signup_status: needsEmail ? "pending_verification" : "pending_approval", created_at: now, updated_at: now,
  });
  audit(db, req, "user.signup", { type: "user", id }, { email: input.email, method: input.passwordHash ? "form" : "google" }, { id, email: input.email });
  let status: string = needsEmail ? "pending_verification" : "pending_approval";
  if (testing) {
    db.update("users", id, { signup_status: "approved", active: 1, updated_at: nowIso() });
    return { id, status: "approved" };
  }
  if (input.emailVerified) status = afterVerified(ctx, req, id);
  else if (!needsEmail) notifyApprovers(db, { id, name: input.name, email: input.email });
  return { id, status };
}

// ===================================================================== public (/auth)
export const signupAuthRouter = Router();

signupAuthRouter.get(
  "/signup-config",
  h((req, res) => {
    const db = req.ctx.db;
    const s = signupSettings(db);
    res.json({ enabled: signupOpen(db), openForTesting: openForTesting(), mode: s.mode, domains: s.domains, emailVerification: emailReady(req.ctx.config), passwordReset: emailReady(req.ctx.config) });
  }),
);

signupAuthRouter.post(
  "/signup",
  h(async (req, res) => {
    const db = req.ctx.db;
    if (!loginThrottle(`signup|${req.ip}`)) throw new HttpError(429, "Too many attempts. Please wait 15 minutes and try again.");
    if (!signupOpen(db)) throw badRequest("Self sign-up isn't available. Please ask an administrator to create your account.");
    const b = parse(
      z.object({
        name: z.string().trim().min(2, "Enter your full name.").max(120),
        email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(200),
        job_title: z.string().trim().max(120).optional().default(""),
        password: z.string().max(200),
      }),
      req.body,
    );
    if (!domainAllowed(db, b.email)) {
      const d = signupSettings(db).domains;
      throw badRequest(`Use your CSI work email (${d.map((x) => "@" + x).join(" or ")}).`, { fields: { email: `Use an address ending in ${d.map((x) => "@" + x).join(" or ")}.` } });
    }
    const problem = passwordProblems(b.password);
    if (problem) throw badRequest(problem, { fields: { password: problem } });
    const emailOn = emailReady(req.ctx.config) && !openForTesting();
    const next = openForTesting() ? "sign_in" : emailOn ? "verify_email" : "await_approval";
    const existing = db.get<{ id: string; name: string; signup_status: string; active: number }>("SELECT id, name, signup_status, active FROM users WHERE email = ?", b.email);
    if (existing) {
      // Same answer as a new sign-up, so the form can't be used to discover who has an account.
      if (existing.signup_status === "pending_verification" && emailOn) await sendVerification(req.ctx, { id: existing.id, name: existing.name, email: b.email });
      else if (emailOn)
        await sendTransactional(req.ctx.config, orgName(db), b.email, "You already have a CSI Workspace account", [
          "Someone tried to create a CSI Workspace account with this email address, but you already have one.",
          "If it was you, sign in, or use “Forgot password?” on the sign-in page. If it wasn't you, you can ignore this email.",
        ], { label: "Go to sign in", url: link(req.ctx, "/login") });
      audit(db, req, "user.signup_duplicate", { type: "user", id: existing.id }, {}, { id: null, email: b.email });
      return res.status(201).json({ ok: true, next });
    }
    const acc = createSignupAccount(req.ctx, req, { name: b.name, email: b.email, job_title: b.job_title, passwordHash: hashPassword(b.password), emailVerified: false });
    if (acc.status === "pending_verification") await sendVerification(req.ctx, { id: acc.id, name: b.name, email: b.email });
    res.status(201).json({ ok: true, next });
  }),
);

signupAuthRouter.post(
  "/verify-email",
  h((req, res) => {
    const b = parse(z.object({ token: z.string().min(20).max(200) }), req.body);
    const userId = consumeToken(req.ctx.db, b.token, "verify_email");
    if (!userId) throw badRequest("This confirmation link has expired or was already used. Sign up again with the same email to get a new link.");
    const status = afterVerified(req.ctx, req, userId);
    res.json({ ok: true, status });
  }),
);

signupAuthRouter.post(
  "/resend-verification",
  h(async (req, res) => {
    const db = req.ctx.db;
    if (!loginThrottle(`resend|${req.ip}`)) throw new HttpError(429, "Too many attempts. Please wait 15 minutes and try again.");
    const b = parse(z.object({ email: z.string().trim().toLowerCase().email().max(200) }), req.body);
    const u = db.get<{ id: string; name: string; signup_status: string }>("SELECT id, name, signup_status FROM users WHERE email = ?", b.email);
    if (u && u.signup_status === "pending_verification" && emailReady(req.ctx.config)) await sendVerification(req.ctx, { id: u.id, name: u.name, email: b.email });
    res.json({ ok: true });
  }),
);

signupAuthRouter.post(
  "/forgot-password",
  h(async (req, res) => {
    const db = req.ctx.db;
    if (!loginThrottle(`forgot|${req.ip}`)) throw new HttpError(429, "Too many attempts. Please wait 15 minutes and try again.");
    const b = parse(z.object({ email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(200) }), req.body);
    const emailOn = emailReady(req.ctx.config);
    const u = db.get<{ id: string; name: string; active: number }>("SELECT id, name, active FROM users WHERE email = ?", b.email);
    if (u && u.active && emailOn) {
      const token = issueToken(db, u.id, "reset_password", 1);
      const r = await sendTransactional(req.ctx.config, orgName(db), b.email, "Reset your CSI Workspace password", [
        `Hi ${u.name.split(" ")[0]},`,
        "Someone asked to reset the password for your CSI Workspace account. The link works for 1 hour and can be used once.",
        "If you didn't ask for this, you can ignore this email and your password stays the same.",
      ], { label: "Choose a new password", url: link(req.ctx, `/reset-password?token=${token}`) });
      if (!r.ok) console.warn(`[signup] reset email failed: ${r.error}`);
      audit(db, req, "auth.password_reset_requested", { type: "user", id: u.id }, {}, { id: u.id, email: b.email });
    }
    // Always the same answer, whether or not the address has an account.
    res.json({ ok: true, emailEnabled: emailOn });
  }),
);

signupAuthRouter.post(
  "/reset-password",
  h((req, res) => {
    const db = req.ctx.db;
    const b = parse(z.object({ token: z.string().min(20).max(200), password: z.string().max(200) }), req.body);
    const problem = passwordProblems(b.password);
    if (problem) throw badRequest(problem, { fields: { password: problem } });
    const userId = consumeToken(db, b.token, "reset_password");
    if (!userId) throw badRequest("This reset link has expired or was already used. Ask for a new one from the sign-in page.");
    db.update("users", userId, { password_hash: hashPassword(b.password), must_change_password: 0, email_verified_at: nowIso(), updated_at: nowIso() });
    db.run("DELETE FROM sessions WHERE user_id = ?", userId); // sign out everywhere
    const email = db.get<{ email: string }>("SELECT email FROM users WHERE id = ?", userId)!.email;
    audit(db, req, "auth.password_reset", { type: "user", id: userId }, {}, { id: userId, email });
    res.json({ ok: true });
  }),
);

// ===================================================================== administrators (/api/admin)
export const signupAdminRouter = Router();

signupAdminRouter.get(
  "/signups",
  h((req, res) => {
    requirePerm(currentUser(req), "admin.users");
    res.json(
      req.ctx.db.all(
        "SELECT id, name, email, job_title, signup_status, email_verified_at, created_at FROM users WHERE signup_status IN ('pending_approval','pending_verification') ORDER BY created_at",
      ),
    );
  }),
);

signupAdminRouter.post(
  "/signups/:id/approve",
  h(async (req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.users");
    const db = req.ctx.db;
    const b = parse(z.object({ role_key: z.string().min(1).max(60), team_id: z.string().max(64).optional().nullable() }), req.body);
    const target = db.get<{ id: string; name: string; email: string; signup_status: string }>("SELECT id, name, email, signup_status FROM users WHERE id = ?", req.params.id);
    if (!target || !["pending_approval", "pending_verification"].includes(target.signup_status)) throw notFound("No pending sign-up found.");
    const role = db.get<{ permissions: string }>("SELECT permissions FROM roles WHERE key = ?", b.role_key);
    if (!role) throw badRequest("Unknown role.", { fields: { role_key: "Choose a role." } });
    if (/"admin\./.test(role.permissions)) requirePerm(u, "admin.roles"); // granting admin powers needs role-management rights
    if (b.team_id && !db.get("SELECT 1 FROM teams WHERE id = ?", b.team_id)) throw badRequest("Unknown team.");
    db.update("users", target.id, { active: 1, signup_status: "approved", role_key: b.role_key, team_id: b.team_id || null, updated_at: nowIso() });
    audit(db, req, "user.signup_approved", { type: "user", id: target.id }, { role: b.role_key, team_id: b.team_id ?? null, was: target.signup_status });
    if (emailReady(req.ctx.config))
      await sendTransactional(req.ctx.config, orgName(db), target.email, "Your CSI Workspace account is ready", [
        `Hi ${target.name.split(" ")[0]},`,
        "An administrator has approved your account. You can now sign in with the email and password you chose.",
      ], { label: "Sign in", url: link(req.ctx, "/login") });
    res.json({ ok: true });
  }),
);

signupAdminRouter.post(
  "/signups/:id/reject",
  h((req, res) => {
    requirePerm(currentUser(req), "admin.users");
    const db = req.ctx.db;
    const target = db.get<{ id: string; signup_status: string }>("SELECT id, signup_status FROM users WHERE id = ?", req.params.id);
    if (!target || !["pending_approval", "pending_verification"].includes(target.signup_status)) throw notFound("No pending sign-up found.");
    db.update("users", target.id, { active: 0, signup_status: "rejected", updated_at: nowIso() });
    audit(db, req, "user.signup_rejected", { type: "user", id: target.id });
    res.json({ ok: true });
  }),
);

signupAdminRouter.get(
  "/signup-settings",
  h((req, res) => {
    requirePerm(currentUser(req), "admin.settings");
    res.json({ ...signupSettings(req.ctx.db), emailConfigured: emailReady(req.ctx.config), roles: req.ctx.db.all("SELECT key, name FROM roles ORDER BY sort_order, name") });
  }),
);

signupAdminRouter.patch(
  "/signup-settings",
  h((req, res) => {
    const u = currentUser(req);
    requirePerm(u, "admin.settings");
    const db = req.ctx.db;
    const b = parse(
      z.object({
        mode: z.enum(["off", "approval", "verified"]),
        allowed_domains: z
          .array(z.string().trim().toLowerCase().regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Enter domains like changescienceteam.com (no @)."))
          .max(10),
        default_role: z.string().min(1).max(60),
      }),
      req.body,
    );
    if (b.mode === "verified" && !emailReady(req.ctx.config)) throw badRequest("Automatic approval needs email to be set up, so people can confirm their address. Use administrator approval for now.");
    if (b.mode !== "off" && !b.allowed_domains.length) throw badRequest("Add at least one allowed email domain.", { fields: { allowed_domains: "Add at least one domain." } });
    const role = db.get<{ permissions: string }>("SELECT permissions FROM roles WHERE key = ?", b.default_role);
    if (!role) throw badRequest("Unknown role.");
    if (/"admin\./.test(role.permissions)) throw badRequest("New sign-ups can't receive an administrator role automatically.");
    setSetting(db, "signup.mode", b.mode, u.id);
    setSetting(db, "signup.allowed_domains", [...new Set(b.allowed_domains)], u.id);
    setSetting(db, "signup.default_role", b.default_role, u.id);
    audit(db, req, "settings.update", null, { signup: b });
    res.json({ ok: true });
  }),
);
