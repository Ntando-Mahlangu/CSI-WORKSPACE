import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import request from "supertest";
import type { AddressInfo } from "node:net";
import { setup } from "./helpers";

const H = { "x-csi-request": "1" };
const emailEnv = { EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "re_test", EMAIL_FROM: "CSI <ws@csi-sender.org>", PUBLIC_URL: "http://ws.csi.test" };
let server: http.Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});
async function mockEmail() {
  const sent: { to: string[]; subject: string; text: string }[] = [];
  server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      sent.push(JSON.parse(b));
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  process.env.EMAIL_API_BASE_URL = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  return sent;
}
const tokenFrom = (text: string, path: string) => new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`).exec(text)![1];

async function openSignup(t: Awaited<ReturnType<typeof setup>>, mode = "approval") {
  await (await t.as("grace")).patch("/api/admin/signup-settings", { mode, allowed_domains: ["csi-pilot.org"], default_role: "employee" }).expect(200);
}
const signup = (t: Awaited<ReturnType<typeof setup>>, body: Record<string, string>) => request(t.app).post("/auth/signup").set(H).send(body);
const login = (t: Awaited<ReturnType<typeof setup>>, email: string, password: string) => request(t.app).post("/auth/login").set(H).send({ email, password });

describe("self-service sign-up", () => {
  it("is open to CSI's domain by default, and closed when no domain is allowed", async () => {
    const t = await setup();
    expect((await request(t.app).get("/auth/signup-config")).body).toMatchObject({ enabled: true, domains: ["changescienceteam.com"] });
    await (await t.as("grace")).patch("/api/admin/signup-settings", { mode: "off", allowed_domains: [], default_role: "employee" }).expect(200);
    expect((await request(t.app).get("/auth/signup-config")).body.enabled).toBe(false);
    await signup(t, { name: "New Person", email: "new@csi-pilot.org", password: "Strong-pass-123" }).expect(400);
  });

  it("only accepts CSI work emails and enforces the password policy", async () => {
    const t = await setup();
    await openSignup(t);
    expect((await signup(t, { name: "Outsider", email: "someone@gmail.com", password: "Strong-pass-123" }).expect(400)).body.details.fields.email).toMatch(/csi-pilot\.org/);
    expect((await signup(t, { name: "Weak", email: "weak@csi-pilot.org", password: "short" }).expect(400)).body.details.fields.password).toBeTruthy();
  });

  it("approval mode (no email): request → clear 'waiting' message → admin approves with role/team → can sign in", async () => {
    const t = await setup();
    await openSignup(t);
    const r = await signup(t, { name: "Palesa Ndlovu", email: "palesa@csi-pilot.org", job_title: "Researcher", password: "Strong-pass-123" }).expect(201);
    expect(r.body.next).toBe("await_approval");
    const l = await login(t, "palesa@csi-pilot.org", "Strong-pass-123").expect(403);
    expect(l.body.error).toMatch(/waiting for an administrator/);
    await login(t, "palesa@csi-pilot.org", "wrong-password-1").expect(401); // no hint without the right password
    // administrators are notified; pending accounts are invisible to everyone else
    expect(t.db.get("SELECT 1 FROM notifications WHERE type = 'signup_request' AND user_id = ?", t.userId("grace"))).toBeTruthy();
    expect(((await (await t.as("lerato")).get("/api/lookups")).body.users as { email: string }[]).some((u) => u.email === "palesa@csi-pilot.org")).toBe(false);
    const grace = await t.as("grace");
    const pending = (await grace.get("/api/admin/signups").expect(200)).body;
    expect(pending[0]).toMatchObject({ email: "palesa@csi-pilot.org", signup_status: "pending_approval" });
    await (await t.as("lerato")).post(`/api/admin/signups/${pending[0].id}/approve`, { role_key: "employee" }).expect(403);
    const team = t.db.get<{ id: string }>("SELECT id FROM teams WHERE name = 'Research & Knowledge'")!.id;
    await grace.post(`/api/admin/signups/${pending[0].id}/approve`, { role_key: "employee", team_id: team }).expect(200);
    await login(t, "palesa@csi-pilot.org", "Strong-pass-123").expect(200);
    expect(t.db.get("SELECT 1 FROM audit_log WHERE action = 'user.signup_approved'")).toBeTruthy();
  });

  it("doesn't reveal whether an email already has an account", async () => {
    const t = await setup();
    await openSignup(t);
    t.db.run("UPDATE users SET email = 'lerato@csi-pilot.org' WHERE email = 'lerato@demo.csi.example'");
    const a = await signup(t, { name: "Someone", email: "lerato@csi-pilot.org", password: "Strong-pass-123" }).expect(201);
    const b = await signup(t, { name: "Someone", email: "brandnew@csi-pilot.org", password: "Strong-pass-123" }).expect(201);
    expect(a.body).toEqual(b.body);
    // the existing account is untouched
    expect(t.db.get<{ n: number }>("SELECT COUNT(*) n FROM users WHERE email = 'lerato@csi-pilot.org'")!.n).toBe(1);
  });

  it("rejected requests can't sign in", async () => {
    const t = await setup();
    await openSignup(t);
    await signup(t, { name: "No Thanks", email: "nope@csi-pilot.org", password: "Strong-pass-123" }).expect(201);
    const grace = await t.as("grace");
    const id = (await grace.get("/api/admin/signups")).body[0].id;
    await grace.post(`/api/admin/signups/${id}/reject`).expect(200);
    await login(t, "nope@csi-pilot.org", "Strong-pass-123").expect(401);
  });

  it("with email: confirm address first; 'verified' mode then approves automatically", async () => {
    const sent = await mockEmail();
    const t = await setup({ env: emailEnv });
    await openSignup(t, "verified");
    expect((await signup(t, { name: "Sizwe Mabena", email: "sizwe@csi-pilot.org", password: "Strong-pass-123" }).expect(201)).body.next).toBe("verify_email");
    expect((await login(t, "sizwe@csi-pilot.org", "Strong-pass-123").expect(403)).body.error).toMatch(/confirm your email/);
    const mail = sent.find((m) => m.to[0] === "sizwe@csi-pilot.org")!;
    expect(mail.text).toContain("http://ws.csi.test/verify-email?token=");
    const token = tokenFrom(mail.text, "verify-email");
    expect((await request(t.app).post("/auth/verify-email").set(H).send({ token }).expect(200)).body.status).toBe("approved");
    await request(t.app).post("/auth/verify-email").set(H).send({ token }).expect(400); // single use
    await login(t, "sizwe@csi-pilot.org", "Strong-pass-123").expect(200);
  });

  it("with email in approval mode: confirming the address queues it for an administrator", async () => {
    const sent = await mockEmail();
    const t = await setup({ env: emailEnv });
    await openSignup(t, "approval");
    await signup(t, { name: "Kim Lee", email: "kim@csi-pilot.org", password: "Strong-pass-123" }).expect(201);
    const token = tokenFrom(sent.find((m) => m.to[0] === "kim@csi-pilot.org")!.text, "verify-email");
    expect((await request(t.app).post("/auth/verify-email").set(H).send({ token }).expect(200)).body.status).toBe("pending_approval");
    expect((await login(t, "kim@csi-pilot.org", "Strong-pass-123").expect(403)).body.error).toMatch(/waiting/);
  });

  it("automatic approval needs email, and sign-ups can never get an administrator role by default", async () => {
    const t = await setup();
    const grace = await t.as("grace");
    expect((await grace.patch("/api/admin/signup-settings", { mode: "verified", allowed_domains: ["csi-pilot.org"], default_role: "employee" }).expect(400)).body.error).toMatch(/needs email/);
    await grace.patch("/api/admin/signup-settings", { mode: "approval", allowed_domains: ["csi-pilot.org"], default_role: "admin" }).expect(400);
    await grace.patch("/api/admin/signup-settings", { mode: "approval", allowed_domains: ["@bad"], default_role: "employee" }).expect(400);
    await (await t.as("lerato")).patch("/api/admin/signup-settings", { mode: "off", allowed_domains: [], default_role: "employee" }).expect(403);
  });
});

describe("forgot password", () => {
  it("gives the same answer for any address, emails a one-time link, and the reset signs out everywhere", async () => {
    const sent = await mockEmail();
    const t = await setup({ env: emailEnv });
    const thaboId = t.userId("thabo");
    t.db.run("UPDATE users SET email = 'thabo@csi-pilot.org' WHERE email = 'thabo@demo.csi.example'");
    const oldSession = await request.agent(t.app).post("/auth/login").set(H).send({ email: "thabo@csi-pilot.org", password: "Test-password-123" });
    expect(oldSession.status).toBe(200);
    const a = await request(t.app).post("/auth/forgot-password").set(H).send({ email: "thabo@csi-pilot.org" }).expect(200);
    const b = await request(t.app).post("/auth/forgot-password").set(H).send({ email: "nobody@csi-pilot.org" }).expect(200);
    expect(a.body).toEqual(b.body);
    const mail = sent.find((m) => m.to[0] === "thabo@csi-pilot.org")!;
    const token = tokenFrom(mail.text, "reset-password");
    await request(t.app).post("/auth/reset-password").set(H).send({ token, password: "short" }).expect(400);
    await request(t.app).post("/auth/reset-password").set(H).send({ token, password: "Brand-new-pass-456" }).expect(200);
    await request(t.app).post("/auth/reset-password").set(H).send({ token, password: "Another-pass-789" }).expect(400); // used
    expect(t.db.get<{ n: number }>("SELECT COUNT(*) n FROM sessions WHERE user_id = ?", thaboId)!.n).toBe(0);
    await login(t, "thabo@csi-pilot.org", "Test-password-123").expect(401);
    await login(t, "thabo@csi-pilot.org", "Brand-new-pass-456").expect(200);
  });

  it("without email it tells people to ask an administrator", async () => {
    const t = await setup();
    const r = await request(t.app).post("/auth/forgot-password").set(H).send({ email: "lerato@demo.csi.example" }).expect(200);
    expect(r.body.emailEnabled).toBe(false);
  });
});

describe("migration 120: approve existing sign-ups", () => {
  it("activates accounts that were waiting; it runs once, so later sign-ups still need approval", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const t = await setup();
    await (await t.as("grace")).patch("/api/admin/signup-settings", { mode: "approval", allowed_domains: ["changescienceteam.com"], default_role: "employee" }).expect(200);
    await signup(t, { name: "Waiting Person", email: "waiting@changescienceteam.com", password: "Strong-pass-123" }).expect(201);
    const login = () => request(t.app).post("/auth/login").set("x-csi-request", "1").send({ email: "waiting@changescienceteam.com", password: "Strong-pass-123" });
    await login().expect(403);
    t.db.raw.exec(fs.readFileSync(path.join("server/db/migrations/120_approve_existing_signups.sql"), "utf8"));
    await login().expect(200);
    expect(t.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations WHERE name = '120_approve_existing_signups.sql'")?.n).toBe(1); // runs once only
  });
});
