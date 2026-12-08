-- Google Workspace integration bookkeeping.
ALTER TABLE reports ADD COLUMN google_doc_id TEXT;          -- Drive file id of the Google Doc this report was saved to
ALTER TABLE meetings ADD COLUMN calendar_sync TEXT NOT NULL DEFAULT ''; -- '' | pushed (CSI created the event) | imported (from Google Calendar)
