import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/app-state";
import { fmtDate } from "../../lib/format";
import { Badge, Button, EmptyState, ErrorState, Loading, Modal } from "../../components/ui";
import { ProjectSelect } from "../../components/records";

interface GEvent { id: string; title: string; date: string | null; start_time: string | null; end_time: string | null; location: string; link: string; attendees: number; meeting_id: string | null }

/** Lists upcoming events on CSI's shared Google Calendar and imports one as a meeting record. */
export function ImportCalendarModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useApi<{ events: GEvent[] }>(open ? "/google/calendar/events" : null, { days: 30 });
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState("");
  const importOne = async (e: GEvent) => {
    setBusy(e.id);
    try {
      const r = await api.post<{ meeting_id: string; already?: boolean }>("/google/calendar/import", { event_id: e.id, project_id: project || null });
      toast.success(r.already ? "Already imported. Opening it." : "Imported from Google Calendar");
      onClose();
      nav(`/meetings/${r.meeting_id}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Import from Google Calendar" wide footer={<Button onClick={onClose}>Close</Button>}>
      <p className="small muted">Upcoming events (next 30 days) on CSI's shared Google Calendar. Importing creates a meeting record here and adds participants whose emails match CSI Workspace accounts.</p>
      <ProjectSelect label="Link imported meeting to project (optional)" value={project} onChange={setProject} onlyContributable />
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Loading /> : !data?.events.length ? (
        <EmptyState icon="calendar" title="No upcoming events on the shared calendar" />
      ) : (
        <div className="list card">
          {data.events.map((e) => (
            <div className="list-item" key={e.id}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="title">{e.title}</div>
                <div className="meta">
                  <span>{e.date ? fmtDate(e.date, { year: true }) : "No date"}{e.start_time ? ` · ${e.start_time}${e.end_time ? `–${e.end_time}` : ""}` : " · all day"}</span>
                  {e.location && <span>{e.location}</span>}
                  {e.attendees > 0 && <span>{e.attendees} attendee{e.attendees === 1 ? "" : "s"}</span>}
                </div>
              </div>
              {e.meeting_id ? (
                <Button size="sm" onClick={() => { onClose(); nav(`/meetings/${e.meeting_id}`); }}><Badge tone="ok" icon="check">Imported</Badge> Open</Button>
              ) : (
                <Button size="sm" variant="primary" loading={busy === e.id} onClick={() => importOne(e)}>Import</Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
