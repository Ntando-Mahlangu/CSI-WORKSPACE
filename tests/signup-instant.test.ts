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

describe("instant sign-up (the default)", () => {
  it("lets a CSI work email sign in straight away, and still rejects other domains", async () => {
    const t = await setup();
    expect((await request(t.app).get("/auth/signup-config")).body).toMatchObject({ enabled: true, mode: "instant", domains: ["changescienceteam.com"] });
    expect((await signup(t, { name: "New Staff", email: "new.staff@changescienceteam.com", password: "Strong-pass-123" }).expect(201)).body.next).toBe("sign_in");
    await login(t, "new.staff@changescienceteam.com", "Strong-pass-123").expect(200);
    await signup(t, { name: "Outsider", email: "someone@gmail.com", password: "Strong-pass-123" }).expect(400);
  });
});
