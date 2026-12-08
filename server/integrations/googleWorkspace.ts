/**
 * Google Drive / Docs / Calendar via a Google Cloud *service account* ("robot" account).
 *
 * Setup (see docs/GOOGLE_SETUP.md):
 *   GOOGLE_SERVICE_ACCOUNT_JSON  the service account key file (raw JSON or base64 of it)
 *   GOOGLE_DRIVE_FOLDER_ID       a folder in a Shared Drive, shared with the service account (Content manager)
 *   GOOGLE_CALENDAR_ID           a calendar shared with the service account ("Make changes to events")
 *
 * The service account only sees what is explicitly shared with it. Auth uses the standard OAuth 2.0
 * JWT-bearer flow (RS256-signed assertion → short-lived access token), implemented with node:crypto.
 */
import crypto from "node:crypto";

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri: string;
}

export interface GoogleWorkspaceConfig {
  serviceAccount: ServiceAccount | null;
  serviceAccountError: string;
  driveFolderId: string;
  calendarId: string;
}

export function parseServiceAccount(raw: string | undefined): { sa: ServiceAccount | null; error: string } {
  if (!raw || !raw.trim()) return { sa: null, error: "" };
  let text = raw.trim();
  if (!text.startsWith("{")) {
    try {
      text = Buffer.from(text, "base64").toString("utf8");
    } catch {
      return { sa: null, error: "GOOGLE_SERVICE_ACCOUNT_JSON is neither JSON nor base64-encoded JSON." };
    }
  }
  try {
    const j = JSON.parse(text) as Partial<ServiceAccount> & { type?: string };
    if (j.type && j.type !== "service_account") return { sa: null, error: "The key file is not a service account key (type must be service_account)." };
    if (!j.client_email || !j.private_key) return { sa: null, error: "The key file is missing client_email or private_key." };
    return { sa: { client_email: j.client_email, private_key: j.private_key, token_uri: j.token_uri || "https://oauth2.googleapis.com/token" }, error: "" };
  } catch {
    return { sa: null, error: "GOOGLE_SERVICE_ACCOUNT_JSON could not be read as JSON. Paste the whole key file." };
  }
}

export const docsReady = (g: GoogleWorkspaceConfig) => !!g.serviceAccount && !!g.driveFolderId;
export const calendarReady = (g: GoogleWorkspaceConfig) => !!g.serviceAccount && !!g.calendarId;

const SCOPES = {
  drive: "https://www.googleapis.com/auth/drive",
  calendar: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly",
};

// Overridable for tests only.
const apiBase = () => process.env.GOOGLE_API_BASE_URL || "https://www.googleapis.com";

export class GoogleApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const tokenCache = new Map<string, { token: string; exp: number }>();

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export async function accessToken(sa: ServiceAccount, scope: string): Promise<string> {
  const key = `${sa.client_email}|${scope}`;
  const hit = tokenCache.get(key);
  if (hit && hit.exp - 60 > Date.now() / 1000) return hit.token;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope, aud: sa.token_uri, iat: now, exp: now + 3600 }));
  let signature: string;
  try {
    signature = b64url(crypto.sign("RSA-SHA256", Buffer.from(`${header}.${claims}`), sa.private_key));
  } catch {
    throw new GoogleApiError(0, "The service account's private key could not be used. Check GOOGLE_SERVICE_ACCOUNT_JSON.");
  }
  const res = await fetch(sa.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${signature}` }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !body.access_token) throw new GoogleApiError(res.status, `Google sign-in for the service account failed: ${body.error_description || body.error || res.status}`);
  tokenCache.set(key, { token: body.access_token, exp: now + (body.expires_in ?? 3600) });
  return body.access_token;
}

async function call<T>(g: GoogleWorkspaceConfig, scope: string, method: string, path: string, init: { body?: BodyInit; headers?: Record<string, string>; json?: unknown } = {}): Promise<T> {
  if (!g.serviceAccount) throw new GoogleApiError(0, "Google is not configured.");
  const token = await accessToken(g.serviceAccount, scope);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...(init.headers ?? {}) };
  let body = init.body;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${apiBase()}${path}`, { method, headers, body });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data as { error?: { message?: string } } | null)?.error?.message || text.slice(0, 200) || `HTTP ${res.status}`;
    throw new GoogleApiError(res.status, friendly(res.status, msg));
  }
  return data as T;
}

function friendly(status: number, msg: string): string {
  if (status === 404) return `Google could not find the folder or calendar. Check the ID and that it is shared with the service account. (${msg})`;
  if (status === 403) return `The service account doesn't have permission. Share the folder/calendar with it with edit rights. (${msg})`;
  if (status === 401) return `Google rejected the service account's credentials. (${msg})`;
  return `Google responded ${status}: ${msg}`;
}

// ------------------------------------------------------------------ Drive / Docs
export interface DriveFile {
  id: string;
  name: string;
  webViewLink?: string;
}

/** Create (or, with existingId, replace the content of) a Google Doc from HTML in the configured folder. */
export async function saveHtmlAsGoogleDoc(g: GoogleWorkspaceConfig, name: string, html: string, existingId?: string | null): Promise<DriveFile> {
  if (existingId) {
    try {
      return await call<DriveFile>(g, SCOPES.drive, "PATCH", `/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=media&supportsAllDrives=true&fields=id,name,webViewLink`, {
        body: html,
        headers: { "content-type": "text/html; charset=UTF-8" },
      });
    } catch (e) {
      // The doc was deleted or moved out of reach: fall through and create a new one.
      if (!(e instanceof GoogleApiError) || e.status !== 404) throw e;
    }
  }
  const boundary = `csi${crypto.randomBytes(12).toString("hex")}`;
  const meta = { name, mimeType: "application/vnd.google-apps.document", parents: [g.driveFolderId] };
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n--${boundary}--`;
  return call<DriveFile>(g, SCOPES.drive, "POST", `/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink`, {
    body,
    headers: { "content-type": `multipart/related; boundary=${boundary}` },
  });
}

export async function driveFolderInfo(g: GoogleWorkspaceConfig) {
  return call<{ id: string; name: string; driveId?: string; capabilities?: { canAddChildren?: boolean } }>(
    g,
    SCOPES.drive,
    "GET",
    `/drive/v3/files/${encodeURIComponent(g.driveFolderId)}?supportsAllDrives=true&fields=id,name,driveId,mimeType,capabilities(canAddChildren)`,
  );
}

// ------------------------------------------------------------------ Calendar
export interface CalendarEvent {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  hangoutLink?: string;
  htmlLink?: string;
  status?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  attendees?: { email?: string; displayName?: string }[];
}

const calPath = (g: GoogleWorkspaceConfig) => `/calendar/v3/calendars/${encodeURIComponent(g.calendarId)}`;

export async function calendarInfo(g: GoogleWorkspaceConfig) {
  return call<{ id: string; summary?: string; timeZone?: string }>(g, SCOPES.calendar, "GET", calPath(g));
}

export async function upsertEvent(g: GoogleWorkspaceConfig, ev: Omit<CalendarEvent, "id">, existingId?: string | null): Promise<CalendarEvent> {
  if (existingId) {
    try {
      return await call<CalendarEvent>(g, SCOPES.calendar, "PUT", `${calPath(g)}/events/${encodeURIComponent(existingId)}`, { json: ev });
    } catch (e) {
      if (!(e instanceof GoogleApiError) || (e.status !== 404 && e.status !== 410)) throw e;
    }
  }
  return call<CalendarEvent>(g, SCOPES.calendar, "POST", `${calPath(g)}/events`, { json: ev });
}

export async function deleteEvent(g: GoogleWorkspaceConfig, id: string): Promise<void> {
  try {
    await call(g, SCOPES.calendar, "DELETE", `${calPath(g)}/events/${encodeURIComponent(id)}`);
  } catch (e) {
    if (!(e instanceof GoogleApiError) || (e.status !== 404 && e.status !== 410)) throw e;
  }
}

export async function listUpcomingEvents(g: GoogleWorkspaceConfig, days: number): Promise<CalendarEvent[]> {
  const now = new Date();
  const q = new URLSearchParams({
    timeMin: now.toISOString(),
    timeMax: new Date(now.getTime() + days * 86400000).toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "100",
  });
  const r = await call<{ items?: CalendarEvent[] }>(g, SCOPES.calendar, "GET", `${calPath(g)}/events?${q}`);
  return (r.items ?? []).filter((e) => e.status !== "cancelled");
}

/** Split a Google event start/end into CSI meeting fields (local date + HH:MM in the event's time zone). */
export function eventToLocal(dt: { date?: string; dateTime?: string; timeZone?: string } | undefined, fallbackTz: string): { date: string | null; time: string | null; tz: string } {
  if (!dt) return { date: null, time: null, tz: fallbackTz };
  if (dt.date) return { date: dt.date, time: null, tz: dt.timeZone || fallbackTz };
  if (!dt.dateTime) return { date: null, time: null, tz: fallbackTz };
  const tz = dt.timeZone || fallbackTz;
  const d = new Date(dt.dateTime);
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, tz };
  } catch {
    return { date: dt.dateTime.slice(0, 10), time: dt.dateTime.slice(11, 16), tz };
  }
}
