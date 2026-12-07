import { describe, it, expect, afterEach, beforeAll } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { setup } from "./helpers";
import { sendPending, queueDigests } from "../server/email";
import { runRule } from "../server/automation";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "csi-ops-"));
beforeAll(() => {
  process.env.BACKUP_DIR = path.join(tmp, "backups");
});

// ------------------------------------------------------------------ backups
describe("backups", () => {
  it("admins create, list and download a consistent snapshot; others are refused", async () => {
    const t = await setup();
    const grace = await t.as("grace");
    const created = await grace.post("/api/admin/backups").expect(201);
    expect(created.body.name).toMatch(/^csi-backup-\d{8}-\d{6}-manual\.db$/);
    const list = await grace.get("/api/admin/backups").expect(200);
    expect(list.body.backups.map((b: { name: string }) => b.name)).toContain(created.body.name);
    const dl = await grace.get(`/api/admin/backups/${created.body.name}/download`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect((dl.body as Buffer).subarray(0, 15).toString()).toBe("SQLite format 3");
    expect(t.db.get("SELECT 1 FROM audit_log WHERE action = 'data.backup_download'")).toBeTruthy();
    await (await t.as("lerato")).post("/api/admin/backups").expect(403);
    await grace.get("/api/admin/backups/..%2F..%2Fetc%2Fpasswd/download").expect(404);
  });

  it("keeps only the configured number of backups", async () => {
    const t = await setup();
    const grace = await t.as("grace");
    await grace.patch("/api/admin/backups/settings", { keep: 2 }).expect(200);
    for (let i = 0; i < 4; i++) await grace.post("/api/admin/backups").expect(201);
    expect((await grace.get("/api/admin/backups")).body.backups.length).toBe(2);
  });
});

// ------------------------------------------------------------------ email
describe("email notifications", () => {
  let server: http.Server | null = null;
  afterEach(() => {
    server?.close();
    server = null;
  });
  async function mockResend() {
    const sent: { to: string[]; subject: string; html: string; text: string }[] = [];
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        sent.push(JSON.parse(body));
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"id":"x"}');
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    process.env.EMAIL_API_BASE_URL = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    return sent;
  }
  const env = { EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "re_test", EMAIL_FROM: "CSI Workspace <workspace@csi.test-sender.org>", PUBLIC_URL: "http://workspace.example.org" };
  const realAddress = (t: Awaited<ReturnType<typeof setup>>, u: string) => t.db.run("UPDATE users SET email = ? WHERE email = ?", `${u}@csi-pilot.org`, `${u}@demo.csi.example`);

  it("queues nothing while email is not configured or not switched on", async () => {
    const t = await setup();
    const grace = await t.as("grace");
    await grace.patch("/api/admin/email", { enabled: true }).expect(400);
    const t2 = await setup({ env });
    await (await t2.as("sipho")).post("/api/tasks", { title: "x", assignee_id: t2.userId("lerato"), project_id: t2.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Unmasking'")!.id }).expect(201);
    expect(t2.db.get<{ n: number }>("SELECT COUNT(*) n FROM email_outbox")!.n).toBe(0);
  });

  it("emails important notifications at once, links to the public URL, and escapes content", async () => {
    const sent = await mockResend();
    const t = await setup({ env });
    const leratoId = t.userId("lerato");
    realAddress(t, "lerato");
    await (await t.as("grace")).patch("/api/admin/email", { enabled: true }).expect(200);
    const unm = t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Unmasking'")!.id;
    await (await t.as("sipho")).post("/api/tasks", { title: "Prepare <b>agenda</b>", assignee_id: leratoId, project_id: unm }).expect(201);
    const r = await sendPending({ db: t.db, config: t.config });
    expect(r.sent).toBe(1);
    expect(sent[0].to).toEqual(["lerato@csi-pilot.org"]);
    expect(sent[0].html).toContain("http://workspace.example.org/tasks/");
    expect(sent[0].html).toContain("&lt;b&gt;agenda&lt;/b&gt;");
    expect(sent[0].html).not.toContain("<b>agenda</b>");
  });

  it("respects personal email preferences and never emails test domains", async () => {
    await mockResend();
    const t = await setup({ env });
    await (await t.as("grace")).patch("/api/admin/email", { enabled: true }).expect(200);
    const unm = t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Unmasking'")!.id;
    // demo address (.example) → skipped
    await (await t.as("sipho")).post("/api/tasks", { title: "A", assignee_id: t.userId("lerato"), project_id: unm }).expect(201);
    expect(t.db.get<{ status: string }>("SELECT status FROM email_outbox")!.status).toBe("skipped");
    // real address but preference "digest" → nothing immediate
    const thaboId = t.userId("thabo");
    await (await t.as("thabo")).patch("/api/me", { preferences: { emailNotifications: "digest" } }).expect(200);
    realAddress(t, "thabo");
    const rki = t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Research & Knowledge Initiative'")!.id;
    await (await t.as("zanele")).post("/api/tasks", { title: "B", assignee_id: thaboId, project_id: rki }).expect(201);
    expect(t.db.get<{ n: number }>("SELECT COUNT(*) n FROM email_outbox WHERE to_email = 'thabo@csi-pilot.org'")!.n).toBe(0);
  });

  it("sends one daily digest per person, once per day", async () => {
    const sent = await mockResend();
    const t = await setup({ env });
    realAddress(t, "lerato");
    await (await t.as("grace")).patch("/api/admin/email", { enabled: true }).expect(200);
    const a = queueDigests(t.db, { ignoreHour: true });
    const b = queueDigests(t.db, { ignoreHour: true });
    expect(a.queued).toBeGreaterThan(0);
    expect(b.queued).toBe(0);
    await sendPending({ db: t.db, config: t.config }, 100);
    const lerato = sent.filter((m) => m.to[0] === "lerato@csi-pilot.org");
    expect(lerato).toHaveLength(1);
    expect(lerato[0].text).toMatch(/due today/);
  });

  it("retries failed deliveries and records the error", async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(422);
      res.end('{"message":"invalid from"}');
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    process.env.EMAIL_API_BASE_URL = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    const t = await setup({ env });
    const leratoId = t.userId("lerato");
    realAddress(t, "lerato");
    await (await t.as("grace")).patch("/api/admin/email", { enabled: true }).expect(200);
    await (await t.as("sipho")).post("/api/tasks", { title: "C", assignee_id: leratoId, project_id: t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Unmasking'")!.id }).expect(201);
    const r = await sendPending({ db: t.db, config: t.config });
    expect(r.failed).toBe(1);
    const row = t.db.get<{ status: string; attempts: number; last_error: string }>("SELECT status, attempts, last_error FROM email_outbox")!;
    expect(row).toMatchObject({ status: "pending", attempts: 1 });
    expect(row.last_error).toContain("422");
  });

  it("the daily digest automation rule reports when email is off", async () => {
    const t = await setup();
    const r = runRule({ db: t.db, config: t.config }, "email_daily_digest", { force: true });
    expect(r.detail).toMatch(/not configured|not switched on/);
  });
});

// ------------------------------------------------------------------ uploads
describe("file uploads", () => {
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(200, 32)]);
  const opts = { env: { UPLOAD_DIR: path.join(tmp, "uploads") } };

  it("uploads a document to a record and downloads it only with access to that record", async () => {
    const t = await setup(opts);
    const unm = t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Unmasking'")!.id;
    const lerato = await t.as("lerato");
    const up = await lerato
      .upload(`/api/attachments/upload?entity_type=project&entity_id=${unm}&title=Pilot%20plan`, pdf, { "content-type": "application/pdf", "x-file-name": encodeURIComponent("pilot plan.pdf") })
      .expect(201);
    expect(up.body).toMatchObject({ kind: "file", file_name: "pilot plan.pdf", mime_type: "application/pdf", size_bytes: pdf.length });
    const dl = await lerato.get(up.body.url).expect(200);
    expect(dl.headers["content-disposition"]).toMatch(/^attachment;/);
    expect(dl.headers["content-type"]).toBe("application/pdf");
    // restricted project: non-member gets 404 for upload target and file
    const retreat = t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Leadership Retreat Planning'")!.id;
    const pieter = await t.as("pieter");
    const secret = await pieter.upload(`/api/attachments/upload?entity_type=project&entity_id=${retreat}`, pdf, { "content-type": "application/pdf", "x-file-name": "venues.pdf" }).expect(201);
    await lerato.get(secret.body.url).expect(404);
    await (await t.as("grace")).get(secret.body.url).expect(404);
    await pieter.get(secret.body.url).expect(200);
  });

  it("rejects disallowed types, disguised files and oversized uploads", async () => {
    const t = await setup({ env: { ...opts.env, MAX_UPLOAD_MB: "1" } });
    const unm = t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Unmasking'")!.id;
    const lerato = await t.as("lerato");
    const u = (name: string, body: Buffer) => lerato.upload(`/api/attachments/upload?entity_type=project&entity_id=${unm}`, body, { "content-type": "application/octet-stream", "x-file-name": name });
    expect((await u("page.html", Buffer.from("<script>alert(1)</script>")).expect(400)).body.error).toMatch(/isn't allowed/);
    expect((await u("tool.exe", Buffer.from("MZ...")).expect(400)).body.error).toMatch(/isn't allowed/);
    expect((await u("fake.pdf", Buffer.from("<html><script>x</script></html>")).expect(400)).body.error).toMatch(/don't match/);
    await u("big.pdf", Buffer.concat([Buffer.from("%PDF"), Buffer.alloc(1.5 * 1024 * 1024)])).expect(413);
  });

  it("deleting the attachment removes the stored file", async () => {
    const t = await setup(opts);
    const unm = t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='Unmasking'")!.id;
    const lerato = await t.as("lerato");
    const up = await lerato.upload(`/api/attachments/upload?entity_type=project&entity_id=${unm}`, pdf, { "content-type": "application/pdf", "x-file-name": "x.pdf" }).expect(201);
    const key = t.db.get<{ storage_key: string }>("SELECT storage_key FROM attachments WHERE id = ?", up.body.id)!.storage_key;
    expect(fs.existsSync(path.join(tmp, "uploads", key))).toBe(true);
    await lerato.del(`/api/attachments/${up.body.id}`).expect(200);
    expect(fs.existsSync(path.join(tmp, "uploads", key))).toBe(false);
    await lerato.get(up.body.url).expect(404);
  });
});
