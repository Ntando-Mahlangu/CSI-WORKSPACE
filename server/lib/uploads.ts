/**
 * Uploaded file storage on the server's disk (the persistent volume in production).
 * Files are stored under random names; the original name is kept only as metadata.
 * The content type is decided by the server from an allow-list (never trusted from the client),
 * and files are always served as downloads so nothing uploaded can run inside the app.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Db } from "../db/index.js";
import type { AppConfig } from "./context.js";

export const ALLOWED_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function uploadDir(db: Db, c: AppConfig): string {
  if (c.uploadDir) return path.resolve(c.uploadDir);
  const base = db.file === ":memory:" ? path.resolve("data") : path.dirname(path.resolve(db.file));
  return path.join(base, "uploads");
}

export function extensionOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim());
  return m ? m[1].toLowerCase() : "";
}

/** Keep a readable, safe display name (no paths, control characters or quotes). */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
  return cleaned || "file";
}

/** Light content check so a renamed executable/HTML can't pose as a document or image. */
export function looksLike(ext: string, buf: Buffer): boolean {
  const head = buf.subarray(0, 8);
  const starts = (...b: number[]) => b.every((v, i) => head[i] === v);
  switch (ext) {
    case "pdf":
      return starts(0x25, 0x50, 0x44, 0x46); // %PDF
    case "png":
      return starts(0x89, 0x50, 0x4e, 0x47);
    case "jpg":
    case "jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "gif":
      return starts(0x47, 0x49, 0x46, 0x38);
    case "webp":
      return starts(0x52, 0x49, 0x46, 0x46) && buf.subarray(8, 12).toString("latin1") === "WEBP";
    case "docx":
    case "xlsx":
    case "pptx":
    case "odt":
    case "ods":
    case "odp":
      return starts(0x50, 0x4b, 0x03, 0x04); // zip container
    case "doc":
    case "xls":
    case "ppt":
      return starts(0xd0, 0xcf, 0x11, 0xe0); // OLE container
    case "txt":
    case "csv":
    case "md":
      return !buf.subarray(0, 4096).includes(0); // text: no NUL bytes
    default:
      return false;
  }
}

export function storeFile(db: Db, c: AppConfig, buf: Buffer, ext: string): string {
  const dir = uploadDir(db, c);
  fs.mkdirSync(dir, { recursive: true });
  const key = `${crypto.randomBytes(16).toString("hex")}.${ext}`;
  fs.writeFileSync(path.join(dir, key), buf, { flag: "wx" });
  return key;
}

export function filePath(db: Db, c: AppConfig, key: string): string | null {
  if (!/^[a-f0-9]{32}\.[a-z0-9]{1,8}$/.test(key)) return null;
  const p = path.join(uploadDir(db, c), key);
  return fs.existsSync(p) ? p : null;
}

export function removeFile(db: Db, c: AppConfig, key: string | null) {
  if (!key) return;
  const p = filePath(db, c, key);
  if (p) fs.rmSync(p, { force: true });
}
