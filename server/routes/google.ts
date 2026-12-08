/**
 * Google Workspace features:
 *   - Save a report as a Google Doc in CSI's shared Drive folder (re-saving updates the same Doc).
 *   - Put a meeting on the shared Google Calendar (kept in sync when the meeting changes/cancels).
 *   - List upcoming events on the shared calendar and import them as CSI meetings.
 *   - Admin connection test.
 */
import { Router } from "express";
import { z } from "zod";
import type { AppContext, AuthUser } from "../lib/context.js";
import { can, currentUser, requirePerm } from "../lib/context.js";
import { h, parse, badRequest, forbidden, notFound, HttpError, zOptId } from "../lib/http.js";
import { newId, nowIso, addDays } from "../lib/ids.js";
import { audit, activity, getSetting } from "../lib/events.js";
import { canManageMeeting, canViewProject, canViewReport, canContributeProject } from "../lib/access.js";
import { canEditReport, canReviewReport, renderHtml, type ReportRow } from "./reports.js";
import {
  GoogleApiError,
  calendarInfo,
  calendarReady,
  deleteEvent,
  docsReady,
  driveFolderInfo,
  eventToLocal,
  listUpcomingEvents,
  saveHtmlAsGoogleDoc,
  upsertEvent,
  type CalendarEvent,
} from "../integrations/googleWorkspace.js";

export const googleRouter = Router();

const toHttp = (e: unknown): never => {
  if (e instanceof GoogleApiError) throw new HttpError(502, e.message);
  throw e;
};

googleRouter.get(
  "/google/status",
  h((req, res) => {
    currentUser(req);
    const g = req.ctx.config.googleWorkspace;
    res.json({ docs: docsReady(g), calendar: calendarReady(g) });
  }),
);

// ---------------------------------------------------------------- Docs
googleRouter.post(
  "/reports/:id/google-doc",
  h(async (req, res) => {
    const u = currentUser(req);
    const db = req.ctx.db;
    const g = req.ctx.config.googleWorkspace;
    const r = db.get<ReportRow & { google_doc_id: string | null }>("SELECT * FROM reports WHERE id = ?", req.params.id);
    if (!r || !canViewReport(db, u, r.id)) throw notFound("Report not found.");
    if (!docsReady(g)) throw badRequest("Google Docs isn't set up yet. An administrator needs to add the Google service account and Drive folder (see Administration → Integrations).");
    // Saving places a copy in CSI's shared folder, visible to everyone with access to that folder.
    if (!canEditReport(db, u, r) && !canReviewReport(db, u, r)) throw forbidden("Only people who can edit or review this report can save it to Google Docs.");
    const orgName = getSetting(db, "org.name", "Change Science Institute");
    const html = renderHtml(db, r, orgName).replace(/<p class="note">[\s\S]*?<\/p>/, "");
    const name = `${r.title}${["draft", "in_review", "changes_requested"].includes(r.status) ? " (DRAFT)" : ""}`;
    const file = await saveHtmlAsGoogleDoc(g, name, html, r.google_doc_id).catch(toHttp);
    const url = file.webViewLink || `https://docs.google.com/document/d/${file.id}/edit`;
    db.update("reports", r.id, { google_doc_id: file.id, external_doc_url: url, updated_at: nowIso() });
    audit(db, req, "export.google_doc", { type: "report", id: r.id }, { file_id: file.id, updated: r.google_doc_id === file.id });
    activity(db, u, "report.exported", { type: "report", id: r.id, label: r.title }, { projectId: r.project_id, detail: "Saved to Google Docs" });
    res.json({ url, file_id: file.id, updated: r.google_doc_id === file.id });
  }),
);

// ---------------------------------------------------------------- Calendar: CSI meeting → Google
interface MeetingRow {
  id: string;
  title: string;
  purpose: string;
  meeting_date: string;
  start_time: string | null;
  end_time: string | null;
  timezone: string;
  location: string;
  meeting_link: string;
  confidential: number;
  status: string;
  calendar_event_id: string;
  calendar_sync: string;
}

function buildEvent(ctx: AppContext, m: MeetingRow): Omit<CalendarEvent, "id"> {
  const people = ctx.db
    .all<{ name: string | null; external_name: string }>("SELECT u.name, mp.external_name FROM meeting_participants mp LEFT JOIN users u ON u.id = mp.user_id WHERE mp.meeting_id = ?", m.id)
    .map((p) => p.name || p.external_name)
    .filter(Boolean);
  const link = `${ctx.config.publicUrl.replace(/\/$/, "")}/meetings/${m.id}`;
  const description = [m.purpose, people.length ? `Participants: ${people.join(", ")}` : "", m.meeting_link ? `Join: ${m.meeting_link}` : "", `CSI Workspace record: ${link}`]
    .filter(Boolean)
    .join("\n\n");
  const addHour = (t: string) => {
    const [hh, mm] = t.split(":").map(Number);
    const total = Math.min(hh * 60 + mm + 60, 23 * 60 + 59);
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  };
  const when = m.start_time
    ? {
        start: { dateTime: `${m.meeting_date}T${m.start_time}:00`, timeZone: m.timezone },
        end: { dateTime: `${m.meeting_date}T${m.end_time && m.end_time > m.start_time ? m.end_time : addHour(m.start_time)}:00`, timeZone: m.timezone },
      }
    : { start: { date: m.meeting_date }, end: { date: addDays(m.meeting_date, 1) } };
  return { summary: m.title, description, location: m.location || m.meeting_link || undefined, ...when };
}

/** Create or update the Google Calendar event for a meeting. */
export async function syncMeetingToCalendar(ctx: AppContext, meetingId: string): Promise<CalendarEvent> {
  const g = ctx.config.googleWorkspace;
  const m = ctx.db.get<MeetingRow>("SELECT * FROM meetings WHERE id = ?", meetingId);
  if (!m) throw notFound("Meeting not found.");
  if (m.confidential) throw badRequest("Confidential meetings aren't put on the shared calendar, because everyone with access to that calendar would see them.");
  if (m.status === "cancelled") throw badRequest("This meeting was cancelled.");
  const ev = await upsertEvent(g, buildEvent(ctx, m), m.calendar_event_id || null);
  ctx.db.update("meetings", m.id, { calendar_event_id: ev.id, calendar_sync: m.calendar_sync === "imported" ? "imported" : "pushed", updated_at: nowIso() });
  return ev;
}

/** Called after a meeting is edited or cancelled in CSI Workspace. Never throws (runs in the background). */
export function afterMeetingChange(ctx: AppContext, meetingId: string) {
  const g = ctx.config.googleWorkspace;
  if (!calendarReady(g)) return;
  const m = ctx.db.get<MeetingRow>("SELECT * FROM meetings WHERE id = ?", meetingId);
  if (!m || !m.calendar_event_id || m.calendar_sync !== "pushed") return; // only events CSI created
  const job = m.status === "cancelled" || m.confidential ? deleteEvent(g, m.calendar_event_id).then(() => ctx.db.update("meetings", m.id, { calendar_event_id: "", calendar_sync: "" })) : syncMeetingToCalendar(ctx, m.id);
  Promise.resolve(job).catch((e) => console.error(`[google] calendar sync for meeting ${meetingId} failed:`, (e as Error).message));
}

function assertCalendar(ctx: AppContext) {
  if (!calendarReady(ctx.config.googleWorkspace)) throw badRequest("Google Calendar isn't set up yet. An administrator needs to add the Google service account and calendar (see Administration → Integrations).");
}

googleRouter.post(
  "/meetings/:id/calendar",
  h(async (req, res) => {
    const u = currentUser(req);
    assertCalendar(req.ctx);
    if (!canManageMeeting(req.ctx.db, u, req.params.id)) throw forbidden("Only the meeting organiser or project manager can do that.");
    const ev = await syncMeetingToCalendar(req.ctx, req.params.id).catch(toHttp);
    audit(req.ctx.db, req, "integration.calendar_sync", { type: "meeting", id: req.params.id }, { event_id: ev.id });
    res.json({ ok: true, event_id: ev.id, url: ev.htmlLink ?? null });
  }),
);

googleRouter.delete(
  "/meetings/:id/calendar",
  h(async (req, res) => {
    const u = currentUser(req);
    assertCalendar(req.ctx);
    const db = req.ctx.db;
    if (!canManageMeeting(db, u, req.params.id)) throw forbidden("Only the meeting organiser or project manager can do that.");
    const m = db.get<MeetingRow>("SELECT * FROM meetings WHERE id = ?", req.params.id)!;
    if (m.calendar_event_id && m.calendar_sync === "pushed") await deleteEvent(req.ctx.config.googleWorkspace, m.calendar_event_id).catch(toHttp);
    db.update("meetings", m.id, { calendar_event_id: "", calendar_sync: "" });
    audit(db, req, "integration.calendar_remove", { type: "meeting", id: m.id });
    res.json({ ok: true, removed_from_google: m.calendar_sync === "pushed" });
  }),
);

// ---------------------------------------------------------------- Calendar: Google → CSI
function participantIds(ctx: AppContext, ev: CalendarEvent): string[] {
  const emails = (ev.attendees ?? []).map((a) => a.email?.toLowerCase()).filter((e): e is string => !!e);
  if (!emails.length) return [];
  return ctx.db.all<{ id: string }>(`SELECT id FROM users WHERE active = 1 AND lower(email) IN (${emails.map(() => "?").join(",")})`, ...emails).map((r) => r.id);
}

googleRouter.get(
  "/google/calendar/events",
  h(async (req, res) => {
    const u = currentUser(req);
    assertCalendar(req.ctx);
    if (!can(u, "meeting.create")) throw forbidden();
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 90);
    const events = await listUpcomingEvents(req.ctx.config.googleWorkspace, days).catch(toHttp);
    const tz = getSetting(req.ctx.db, "org.timezone", "Africa/Johannesburg");
    const linked = new Map(
      req.ctx.db.all<{ id: string; calendar_event_id: string }>("SELECT id, calendar_event_id FROM meetings WHERE calendar_event_id <> ''").map((r) => [r.calendar_event_id, r.id]),
    );
    res.json({
      events: events.map((e) => {
        const s = eventToLocal(e.start, tz);
        const en = eventToLocal(e.end, tz);
        return { id: e.id, title: e.summary || "(no title)", date: s.date, start_time: s.time, end_time: en.time, location: e.location || "", link: e.hangoutLink || "", attendees: (e.attendees ?? []).length, meeting_id: linked.get(e.id) ?? null };
      }),
    });
  }),
);

googleRouter.post(
  "/google/calendar/import",
  h(async (req, res) => {
    const u = currentUser(req);
    assertCalendar(req.ctx);
    if (!can(u, "meeting.create")) throw forbidden();
    const db = req.ctx.db;
    const b = parse(z.object({ event_id: z.string().min(1).max(1024), project_id: zOptId }), req.body);
    const existing = db.get<{ id: string }>("SELECT id FROM meetings WHERE calendar_event_id = ?", b.event_id);
    if (existing) return res.json({ meeting_id: existing.id, already: true });
    if (b.project_id && (!canViewProject(db, u, b.project_id) || !canContributeProject(db, u, b.project_id))) throw badRequest("You can't add meetings to that project.", { fields: { project_id: "Choose a project you work on." } });
    const tz = getSetting(db, "org.timezone", "Africa/Johannesburg");
    const events = await listUpcomingEvents(req.ctx.config.googleWorkspace, 90).catch(toHttp);
    const ev = events.find((e) => e.id === b.event_id);
    if (!ev) throw notFound("That event isn't on the shared calendar in the next 90 days.");
    const s = eventToLocal(ev.start, tz);
    const en = eventToLocal(ev.end, tz);
    if (!s.date) throw badRequest("That event has no date.");
    const id = newId("mtg");
    const now = nowIso();
    db.tx(() => {
      db.insert("meetings", {
        id, title: (ev.summary || "Meeting").slice(0, 300), meeting_type: "Internal planning", purpose: (ev.description || "").slice(0, 2000),
        project_id: b.project_id, meeting_date: s.date, start_time: s.time, end_time: en.time && s.time && en.time > s.time ? en.time : null, timezone: s.tz,
        location: (ev.location || "").slice(0, 500), meeting_link: ev.hangoutLink || "", organiser_id: u.id, status: "scheduled",
        calendar_event_id: ev.id, calendar_sync: "imported", created_by: u.id, created_at: now, updated_at: now,
      });
      const ids = new Set([u.id, ...participantIds(req.ctx, ev)]);
      for (const pid of ids) db.insert("meeting_participants", { id: newId("mpt"), meeting_id: id, user_id: pid, attendance: "invited" });
    });
    audit(db, req, "integration.calendar_import", { type: "meeting", id }, { event_id: ev.id });
    activity(db, u, "meeting.created", { type: "meeting", id, label: ev.summary || "Meeting" }, { projectId: b.project_id, detail: "Imported from Google Calendar" });
    res.status(201).json({ meeting_id: id });
  }),
);

// ---------------------------------------------------------------- admin test
googleRouter.post(
  "/admin/google/test",
  h(async (req, res) => {
    const u: AuthUser = currentUser(req);
    requirePerm(u, "admin.settings");
    const g = req.ctx.config.googleWorkspace;
    const out: { check: string; ok: boolean; detail: string }[] = [];
    if (!g.serviceAccount) {
      out.push({ check: "Service account", ok: false, detail: g.serviceAccountError || "GOOGLE_SERVICE_ACCOUNT_JSON is not set." });
    } else {
      out.push({ check: "Service account", ok: true, detail: g.serviceAccount.client_email });
      if (g.driveFolderId) {
        try {
          const f = await driveFolderInfo(g);
          const shared = !!f.driveId;
          out.push({
            check: "Drive folder",
            ok: shared && f.capabilities?.canAddChildren !== false,
            detail: !shared ? `“${f.name}” is not in a Shared Drive. Service accounts can only create Docs inside a Shared Drive.` : f.capabilities?.canAddChildren === false ? `“${f.name}” is read-only for the service account. Give it Content manager access.` : `“${f.name}” (Shared Drive): ready.`,
          });
        } catch (e) {
          out.push({ check: "Drive folder", ok: false, detail: (e as Error).message });
        }
      } else out.push({ check: "Drive folder", ok: false, detail: "GOOGLE_DRIVE_FOLDER_ID is not set (needed for Google Docs)." });
      if (g.calendarId) {
        try {
          const c = await calendarInfo(g);
          out.push({ check: "Calendar", ok: true, detail: `“${c.summary ?? c.id}”${c.timeZone ? ` (${c.timeZone})` : ""}: ready.` });
        } catch (e) {
          out.push({ check: "Calendar", ok: false, detail: (e as Error).message });
        }
      } else out.push({ check: "Calendar", ok: false, detail: "GOOGLE_CALENDAR_ID is not set (needed for Calendar)." });
    }
    audit(req.ctx.db, req, "integration.google_test", null, { ok: out.every((c) => c.ok) });
    res.json({ checks: out });
  }),
);
