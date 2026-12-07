/**
 * Database backups.
 *
 * - Snapshots are consistent copies made with SQLite's `VACUUM INTO` (safe while the app runs).
 * - Stored in BACKUP_DIR (default: a `backups` folder next to the database, i.e. on the same
 *   persistent volume). That protects against mistakes and corruption, NOT against losing the
 *   volume itself — administrators should also download a copy regularly (Administration → Data).
 * - A daily automation rule (`daily_backup`) makes one snapshot per day and keeps the newest N.
 */
import fs from "node:fs";
import path from "node:path";
import type { Db } from "./db/index.js";
import { getSetting } from "./lib/events.js";

export const BACKUP_NAME_RE = /^csi-backup-\d{8}-\d{6}(-[a-z]+)?\.db$/;

export function backupDir(db: Db): string {
  if (process.env.BACKUP_DIR) return path.resolve(process.env.BACKUP_DIR);
  const base = db.file === ":memory:" ? path.resolve("data") : path.dirname(path.resolve(db.file));
  return path.join(base, "backups");
}

export interface BackupInfo {
  name: string;
  size_bytes: number;
  created_at: string;
}

export function listBackups(db: Db): BackupInfo[] {
  const dir = backupDir(db);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => BACKUP_NAME_RE.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, size_bytes: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** Create a consistent snapshot of the database and apply the retention count. */
export function createBackup(db: Db, kind: "auto" | "manual" = "manual"): BackupInfo {
  const dir = backupDir(db);
  fs.mkdirSync(dir, { recursive: true });
  // Name it later than every existing backup, so it sorts newest and is never pruned on creation.
  const newest = listBackups(db)[0]?.name.slice(11, 26); // YYYYMMDD-HHMMSS
  let when = new Date();
  if (newest && stamp(when) <= newest) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(newest)!;
    when = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + 1000);
  }
  const name = `csi-backup-${stamp(when)}-${kind}.db`;
  const target = path.join(dir, name);
  // VACUUM INTO takes a string literal; the path is generated above (no user input), quotes escaped defensively.
  db.raw.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  const st = fs.statSync(target);
  pruneBackups(db);
  return { name, size_bytes: st.size, created_at: st.mtime.toISOString() };
}

export function pruneBackups(db: Db): number {
  const keep = Math.max(1, getSetting<number>(db, "backup.keep", 14));
  const all = listBackups(db);
  let removed = 0;
  for (const b of all.slice(keep)) {
    fs.rmSync(path.join(backupDir(db), b.name), { force: true });
    removed++;
  }
  return removed;
}

export function backupPath(db: Db, name: string): string | null {
  if (!BACKUP_NAME_RE.test(name)) return null;
  const p = path.join(backupDir(db), name);
  return fs.existsSync(p) ? p : null;
}

/** True when a backup was already made today (UTC date in the file name). */
export function hasBackupToday(db: Db): boolean {
  const today = stamp().slice(0, 8);
  return listBackups(db).some((b) => b.name.startsWith(`csi-backup-${today}`));
}
