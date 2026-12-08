# CSI Workspace — Implementation Status

_Last verified: 2026-12-08 (local, GitHub Actions and live on Railway)._

## Test results

| Suite | Result |
|---|---|
| `npm run typecheck` (server + client) | passing |
| `npm test`: 20 files / 151 API, permission, AI-layer, backup, email, upload, Google and sign-up tests (in-memory DB) | 151 passed |
| `npm run test:e2e`: Playwright, real built app (desktop + mobile, incl. accessibility) | 10 passed |
| `npm run build` | passing (initial JS ~209 kB, modules lazy-loaded) |

The tests cover:
- sign-in, CSRF protection and throttling
- role and record-level access (restricted projects, confidential meetings, personal tasks, private learning, project-member knowledge, management-only content)
- counts on the personal workspace
- the task review and confirmation workflows and dependency cycles
- meeting extraction, the suggestion review, and the rule that nothing is created automatically
- call-report generation only after approval
- report workflow permissions and safe export
- project progress methods and health factors
- deliverable versions and decision approvals
- knowledge versioning and search exclusions
- Fakawe generation scope and quality flags
- management access
- opportunity confidentiality and signals
- the improvement workflow
- admin safeguards, import validation, permission-aware exports, automation dedupe and retention
- the Claude request shape and fallback, tested against a local mock of the Messages API.

The browser tests also walk the full meeting flow: notes → extraction → accept → approve → call report.

## Fully functional (no external services needed)

- Authentication: password sign-in, sessions, forced password change, throttling, audit.
- Configurable roles and permissions; record-level privacy enforced server-side.
- My CSI Workspace: live counts, outstanding actions, active projects, upcoming meetings, activity feed and quick actions.
- Tasks: create, assign, prioritise, add dependencies and collaborators, the review workflow, confirmation of suggested tasks, comments, document links and CSV export.
- Meetings: structured or pasted/uploaded notes, participants (including external people), rule-based extraction, the review screen, approval, decisions, history and timeline.
- Call reports, project reports and Fakawe digests: generation, editing, versioning, the review/approve/publish workflow and PDF (via print)/HTML/Markdown export.
- Projects and programmes:
  - portfolio, project creation and members
  - milestones, deliverables (submissions with versions and review), and the risk/issue register
  - decision log with management approvals, project updates and dependencies with affected work
  - transparent progress and suggested health.
- Knowledge Hub: categories, tags, procedures, lessons learned, review workflow, versions, restricted access, discovery, related and similar items.
- Global search across 15 record types, filtered by permissions.
- Fakawe reporting periods, dashboard, draft generation with sources and quality flags.
- Management Intelligence: overview, attention required (with reasons), portfolio, decisions, and trends (shown only when there is enough data).
- Opportunity pipeline: kanban and list views, engagements, follow-up tasks, related records, rule-based signals.
- Learning records (shared or private), monthly themes and the improvement register.
- Notifications centre with per-type muting; automation engine with 11 deduplicated rules.
- Administration:
  - users, teams, roles, settings and taxonomies
  - report templates, integration status and automations
  - audit log, CSV import (with preview) and export
  - retention and demo-data purge.
- Responsive layout (mobile bottom navigation), keyboard and screen-reader support, focus states, and status shown with icon and text rather than colour alone.

## Requires credentials or configuration (implemented, but off by default)

| Feature | Needs | Notes |
|---|---|---|
| AI meeting analysis, Fakawe executive overview, knowledge assistant answers, theme summary drafts | `ANTHROPIC_API_KEY` (paid Anthropic API usage) | Verified against a mock of the API, **not** against the live API from this environment. Without a key, the rule-based engine and templates are used and labelled. |
| Google Workspace sign-in | Google Cloud OAuth client + Workspace admin approval | Implemented (OIDC); not tested against Google from this environment. |

## Planned, not yet implemented

- Google Drive file picker/metadata sync, Google Docs generation, Calendar sync, Meet transcript import, Gmail email-to-task. Today these work through pasted document links, PDF/HTML/Markdown export, meeting links and manual task creation.
- Email notifications (needs an SMTP or transactional email provider). Notifications are in-app only.
- Excel (.xlsx) import/export (CSV is supported and opens in Excel and Sheets).
- File uploads stored in the app (documents are referenced by secure link instead).
- Weighted task-level progress and configurable task statuses beyond the defaults (the setting exists; the UI uses the default set).

## Known limitations

- SQLite suits a pilot (tens of users). Use PostgreSQL for organisation-wide scale (migration path in ARCHITECTURE.md).
- Search uses indexed `LIKE` matching, not full-text ranking.
- The automation scheduler runs in-process, so run a single instance.
- Rule-based extraction only finds explicitly marked items. It deliberately does not guess.
- Seeded demo records have no status history, so history panels fill in as people use the app.
- A Fakawe digest only contains what the *generating* user may see. A coordinator who is not a member of a team-visibility project will not see that project in their draft. Grant `project.view_all` to coordinators if CSI wants full coverage.
- Decisions can be approved from either the project's Decisions tab or Management → Decisions. Both use the same permission and audit rules.

## Recommended next steps

1. Pilot with a small group on real work. Configure roles and taxonomies, and purge demo data first.
2. Add `ANTHROPIC_API_KEY` and validate the meeting extraction quality on real CSI notes.
3. Enable Google Workspace sign-in.
4. Build Google Drive and Calendar integration (read-only scopes first).
5. Add email notifications, starting with a daily digest.
6. Plan the move to PostgreSQL and full-text search before an organisation-wide rollout.

## Added on 2026-12-07

- **Automatic backups:** a daily snapshot is kept on the server disk (the newest 14, configurable). Admins can **Back up now**, **Download** backups, and follow the restore steps under Administration → Data & retention. Off-site copies are still manual: download weekly.
- **Email notifications** (Resend or Postmark):
  - Important items (task assigned, review requested, changes requested, decision needed, report to review and so on) are emailed immediately. Everything else goes into one daily summary from 06:00.
  - Each person chooses immediate, daily summary only, or no email.
  - Admins switch email on and send a test from Administration → Settings.
  - Requires `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM`.
  - Verified against a stand-in for the provider's API, not against a live provider account.
- **File uploads** on any record's Documents section:
  - Allowed: PDF, Office, OpenDocument, images, text and CSV, up to 15 MB.
  - Contents are checked against the file type.
  - Files are stored under random names and always served as downloads.
  - Only people who can see the record can download its files.
- **Accessibility:** automated WCAG 2.1 AA checks (axe) run on 24 screens with **zero violations**, and they're now part of the browser test suite. Fixed along the way: text contrast, progress-bar names, the opportunity board structure, stat-card and notification names, underlined in-text links, and the upload control label. This is not a substitute for testing with real screen-reader users.
- **Load test** (production build, 4-core machine, demo data, 50 simultaneous users per test):

  | Request | Avg response | Throughput | Errors |
  |---|---|---|---|
  | Workspace summary | 36 ms | ~1,380/s | 0 |
  | Task list | 75 ms | ~650/s | 0 |
  | Project portfolio (heaviest) | 142 ms | ~350/s | 0 |
  | Search | 121 ms | ~410/s | 0 |
  | Creating tasks (20 writers) | 35 ms | ~555/s | 0 |

  That's far beyond what a pilot of tens of people generates. Railway's server is smaller than the test machine, so expect slower but still comfortable numbers there.

## Added on 2026-12-08: Google Drive, Docs and Calendar

The app connects through a CSI-owned **service account** (setup: docs/GOOGLE_SETUP.md). It only sees the one folder and the one calendar shared with it.
- **Save to Google Docs** on any report. The Doc is created in the shared Drive folder, and saving again updates the same Doc. Only people who can edit or review the report can save it.
- **Add to Google Calendar** on meetings. The event follows edits and cancellations made in CSI Workspace. Confidential meetings are refused.
- **Import from Google Calendar.** Upcoming events on the shared calendar become meetings, and participants are matched by email.
- **Administration → Integrations → Test Google connection** checks each piece and explains any fix needed.
- Tested against a local stand-in for Google's token, Drive and Calendar endpoints, including verification of the signed service-account login. **Not yet tested against Google itself.** That happens when CSI completes the setup and runs the connection test.
- Limitation: without domain-wide delegation, a service account can't send calendar invitations to attendees, so events appear on the shared calendar instead.

## Added on 2026-12-08: self-service sign-up and password reset

- A **Create an account** link on the sign-in page, limited to CSI work-email domains set by an administrator. Sign-up is closed until a domain is set.
- **Administrator approval** (default), or **automatic approval after email confirmation** (needs email set up). Pending requests are listed in Administration → Users with Approve and Reject, and administrators are notified.
- **Forgot password:** emails a one-time 1-hour link and signs the person out everywhere. Without email, it tells people to ask an administrator.
- **Security:**
  - Responses never reveal whether an address has an account.
  - Sign-up, reset and resend are rate-limited.
  - Tokens are single-use and stored only as hashes.
  - New accounts can't automatically receive administrator roles, and granting an admin role on approval needs role-management rights.
  - Every step is audited.
- First-time Google sign-in from an allowed domain becomes a sign-up request.
