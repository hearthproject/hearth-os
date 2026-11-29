import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { imageDimensions, imageMimeType, estimateImageTokens } from "@hearth/agent-runtime";

const SHA256 = /^[a-f0-9]{64}$/;

export interface StoredBlob {
  id: string;
  name: string;
  mimeType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  tokens: number;
}

export interface BlobHandle {
  path: string;
  mimeType: string;
  bytes: number;
}

/**
 * Content-addressed store for chat attachments and image evidence.
 *
 * The id is the SHA-256 of the bytes, so duplicate uploads collapse to one
 * file and a client cannot choose a path. Only the basename extension is kept,
 * and every extension is sanitized before joining.
 */
export class BlobStore {
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
  }

  save(buffer: Buffer, name: string, mimeType: string): StoredBlob {
    const id = createHash("sha256").update(buffer).digest("hex");
    const extension = safeExtension(name);
    const path = join(this.root, `${id}${extension}`);
    if (!existsSync(path)) writeFileSync(path, buffer, { mode: 0o600 });
    const mediaType = mimeType || imageMimeType(path) || "application/octet-stream";
    const dimensions = mediaType.startsWith("image/") ? imageDimensions(buffer, mediaType) : { width: null, height: null };
    return {
      id,
      name: safeName(name),
      mimeType: mediaType,
      bytes: buffer.length,
      width: dimensions.width,
      height: dimensions.height,
      tokens: mediaType.startsWith("image/") ? estimateImageTokens(dimensions.width, dimensions.height) : 0
    };
  }

  open(id: string): BlobHandle | null {
    if (!SHA256.test(id)) return null;
    const match = readdirSync(this.root).find((file) => file.startsWith(`${id}.`) || file === id);
    if (!match) return null;
    const path = join(this.root, match);
    if (!path.startsWith(this.root)) return null;
    return { path, mimeType: mimeForFile(path), bytes: statSync(path).size };
  }

  read(id: string): Buffer | null {
    const handle = this.open(id);
    return handle ? readFileSync(handle.path) : null;
  }

  /** Delete blobs not present in the live attachment id set. */
  prune(referencedIds: Set<string>): number {
    let removed = 0;
    for (const file of readdirSync(this.root)) {
      const id = file.split(".")[0] ?? "";
      if (!SHA256.test(id) || referencedIds.has(id)) continue;
      unlinkSync(join(this.root, file));
      removed += 1;
    }
    return removed;
  }
}

function safeExtension(name: string): string {
  const extension = extname(basename(name)).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(extension) ? extension : ".bin";
}

function safeName(name: string): string {
  return basename(name).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 200) || "attachment";
}

function mimeForFile(path: string): string {
  return imageMimeType(path) ?? MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream";
}

const MIME_BY_EXTENSION: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".pdf": "application/pdf",
  ".html": "text/plain",
  ".htm": "text/plain",
  ".svg": "text/plain",
  ".xml": "text/plain",
  ".js": "text/plain",
  ".zip": "application/zip"
};
