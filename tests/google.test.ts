import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { setup } from "./helpers";

// A local stand-in for Google's token, Drive and Calendar endpoints.
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const seen: { method: string; url: string; body: string; auth?: string; ctype?: string }[] = [];
const events = new Map<string, Record<string, unknown>>();
let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, body, auth: req.headers.authorization, ctype: req.headers["content-type"] });
      const send = (code: number, obj?: unknown) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(obj === undefined ? "" : JSON.stringify(obj));
      };
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/token") {
        const assertion = new URLSearchParams(body).get("assertion")!;
        const [h, c, s] = assertion.split(".");
        const ok = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, "base64url"));
        const claims = JSON.parse(Buffer.from(c, "base64url").toString());
        return ok && claims.iss === "robot@csi.iam.gserviceaccount.com" ? send(200, { access_token: `tok-${claims.scope.length}`, expires_in: 3600 }) : send(401, { error: "invalid_grant" });
      }
      if (url.pathname === "/upload/drive/v3/files" && req.method === "POST") return send(200, { id: "doc1", name: "x", webViewLink: "https://docs.google.com/document/d/doc1/edit" });
      if (url.pathname === "/upload/drive/v3/files/doc1" && req.method === "PATCH") return send(200, { id: "doc1", name: "x", webViewLink: "https://docs.google.com/document/d/doc1/edit" });
      if (url.pathname === "/drive/v3/files/folder1") return send(200, { id: "folder1", name: "CSI Reports", driveId: "sd1", capabilities: { canAddChildren: true } });
      const cal = "/calendar/v3/calendars/cal1";
      if (url.pathname === cal) return send(200, { id: "cal1", summary: "CSI Meetings", timeZone: "Africa/Johannesburg" });
      if (url.pathname === `${cal}/events` && req.method === "POST") {
        const id = `ev${events.size + 1}`;
        events.set(id, { id, ...JSON.parse(body) });
        return send(200, events.get(id));
      }
      if (url.pathname === `${cal}/events` && req.method === "GET")
        return send(200, {
          items: [
            { id: "gev1", summary: "Funder call (from Google)", description: "Quarterly check-in", start: { dateTime: "2027-01-12T08:00:00Z" }, end: { dateTime: "2027-01-12T09:00:00Z" }, attendees: [{ email: "lerato@demo.csi.example" }] },
          ].map((e) => ({ ...e })),
        });
      const m = /^\/calendar\/v3\/calendars\/cal1\/events\/(.+)$/.exec(url.pathname);
      if (m && req.method === "PUT") {
        events.set(m[1], { id: m[1], ...JSON.parse(body) });
        return send(200, events.get(m[1]));
      }
      if (m && req.method === "DELETE") {
        events.delete(m[1]);
        return send(204);
      }
      send(404, { error: { message: "not found" } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.GOOGLE_API_BASE_URL = base;
});
afterAll(() => server.close());

const env = () => ({
  GOOGLE_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify({ type: "service_account", client_email: "robot@csi.iam.gserviceaccount.com", private_key: pem, token_uri: `${base}/token` })).toString("base64"),
  GOOGLE_DRIVE_FOLDER_ID: "folder1",
  GOOGLE_CALENDAR_ID: "cal1",
  PUBLIC_URL: "http://workspace.csi.test",
});

describe("Google Workspace integration", () => {
  it("is reported as not set up, with a clear message, when unconfigured", async () => {
    const t = await setup();
    const sipho = await t.as("sipho");
    expect((await sipho.get("/api/google/status")).body).toEqual({ docs: false, calendar: false });
    const rep = t.db.get<{ id: string }>("SELECT id FROM reports WHERE report_type = 'call_report'")!.id;
    expect((await sipho.post(`/api/reports/${rep}/google-doc`).expect(400)).body.error).toMatch(/isn't set up/);
  });

  it("saves a report as a Google Doc in the shared folder (signed service-account auth) and re-saves to the same Doc", async () => {
    const t = await setup({ env: env() });
    const sipho = await t.as("sipho");
    const rep = t.db.get<{ id: string }>("SELECT id FROM reports WHERE report_type = 'call_report'")!.id;
    const r1 = await sipho.post(`/api/reports/${rep}/google-doc`).expect(200);
    expect(r1.body).toMatchObject({ url: "https://docs.google.com/document/d/doc1/edit", updated: false });
    const up = seen.filter((s) => s.url.startsWith("/upload/drive/v3/files?")).pop()!;
    expect(up.auth).toMatch(/^Bearer tok-/);
    expect(up.ctype).toMatch(/^multipart\/related/);
    expect(up.body).toContain('"parents":["folder1"]');
    expect(up.body).toContain('"mimeType":"application/vnd.google-apps.document"');
    expect(up.body).toContain("Unmasking pilot planning");
    const r2 = await sipho.post(`/api/reports/${rep}/google-doc`).expect(200);
    expect(r2.body.updated).toBe(true);
    expect(t.db.get<{ external_doc_url: string }>("SELECT external_doc_url FROM reports WHERE id = ?", rep)!.external_doc_url).toContain("docs.google.com");
  });

  it("only people who can edit or review a report may save it to the shared folder", async () => {
    const t = await setup({ env: env() });
    const rep = t.db.get<{ id: string }>("SELECT id FROM reports WHERE report_type = 'call_report'")!.id;
    await (await t.as("lerato")).post(`/api/reports/${rep}/google-doc`).expect(403); // participant, can view
    await (await t.as("pieter")).post(`/api/reports/${rep}/google-doc`).expect(403); // can view (org-wide project) but not edit
  });

  it("puts a meeting on the shared calendar, updates it on edit, removes it on cancel", async () => {
    const t = await setup({ env: env() });
    const ayesha = await t.as("ayesha");
    const created = await ayesha.post("/api/meetings", { title: "Partner sync", meeting_type: "Partner meeting", meeting_date: "2027-01-20", start_time: "10:00", end_time: "11:00", project_id: t.db.get<{ id: string }>("SELECT id FROM projects WHERE name='D4C'")!.id, participants: { user_ids: [t.userId("lerato")] } }).expect(201);
    const mid = created.body.id ?? created.body.meeting?.id;
    const r = await ayesha.post(`/api/meetings/${mid}/calendar`).expect(200);
    const ev = events.get(r.body.event_id)!;
    expect(ev).toMatchObject({ summary: "Partner sync", start: { dateTime: "2027-01-20T10:00:00", timeZone: "Africa/Johannesburg" } });
    expect(String(ev.description)).toContain(`http://workspace.csi.test/meetings/${mid}`);
    expect(String(ev.description)).toContain("Lerato Khumalo");
    await ayesha.patch(`/api/meetings/${mid}`, { title: "Partner sync (moved)" }).expect(200);
    await new Promise((res) => setTimeout(res, 200));
    expect(events.get(r.body.event_id)!.summary).toBe("Partner sync (moved)");
    await ayesha.del(`/api/meetings/${mid}`).expect(200);
    await new Promise((res) => setTimeout(res, 200));
    expect(events.has(r.body.event_id)).toBe(false);
  });

  it("never puts confidential meetings on the shared calendar, and non-organisers can't sync", async () => {
    const t = await setup({ env: env() });
    const mgmt = t.db.get<{ id: string }>("SELECT id FROM meetings WHERE title = 'Management meeting'")!.id;
    expect((await (await t.as("naledi")).post(`/api/meetings/${mgmt}/calendar`).expect(400)).body.error).toMatch(/Confidential/);
    const rki = t.db.get<{ id: string }>("SELECT id FROM meetings WHERE title = 'Knowledge Hub launch sync'")!.id;
    await (await t.as("lerato")).post(`/api/meetings/${rki}/calendar`).expect(403);
  });

  it("lists upcoming calendar events and imports one as a CSI meeting with matched participants", async () => {
    const t = await setup({ env: env() });
    const ayesha = await t.as("ayesha");
    const list = await ayesha.get("/api/google/calendar/events").expect(200);
    expect(list.body.events[0]).toMatchObject({ id: "gev1", title: "Funder call (from Google)", date: "2027-01-12", start_time: "10:00", end_time: "11:00", meeting_id: null });
    const imp = await ayesha.post("/api/google/calendar/import", { event_id: "gev1" }).expect(201);
    const m = t.db.get<{ title: string; calendar_sync: string; start_time: string }>("SELECT title, calendar_sync, start_time FROM meetings WHERE id = ?", imp.body.meeting_id)!;
    expect(m).toMatchObject({ title: "Funder call (from Google)", calendar_sync: "imported", start_time: "10:00" });
    const names = t.db.all<{ user_id: string }>("SELECT user_id FROM meeting_participants WHERE meeting_id = ?", imp.body.meeting_id).map((r) => r.user_id);
    expect(names).toContain(t.userId("lerato"));
    expect((await ayesha.post("/api/google/calendar/import", { event_id: "gev1" })).body.already).toBe(true);
  });

  it("admin connection test reports each piece", async () => {
    const t = await setup({ env: env() });
    const r = await (await t.as("grace")).post("/api/admin/google/test").expect(200);
    expect(r.body.checks.map((c: { check: string; ok: boolean }) => [c.check, c.ok])).toEqual([["Service account", true], ["Drive folder", true], ["Calendar", true]]);
    await (await t.as("lerato")).post("/api/admin/google/test").expect(403);
    const bad = await setup({ env: { GOOGLE_SERVICE_ACCOUNT_JSON: "not json" } });
    const rb = await (await bad.as("grace")).post("/api/admin/google/test").expect(200);
    expect(rb.body.checks[0]).toMatchObject({ check: "Service account", ok: false });
  });
});
