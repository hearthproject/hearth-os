import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BlobStore } from "./blob-store.ts";

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("BlobStore", () => {
  it("deduplicates identical bytes by SHA-256", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-blob-"));
    const store = new BlobStore(root);
    const buffer = Buffer.from(PNG_1X1, "base64");
    const first = store.save(buffer, "desktop.png", "image/png");
    const second = store.save(buffer, "copy.png", "image/png");
    expect(first.id).toMatch(/^[a-f0-9]{64}$/);
    expect(second.id).toBe(first.id);
    expect(readdirSync(root)).toHaveLength(1);
    expect(first).toMatchObject({ width: 1, height: 1, tokens: 255, bytes: buffer.length });
  });

  it("rejects invalid ids and never joins a caller-supplied path", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-blob-"));
    const store = new BlobStore(root);
    expect(store.open("../../etc/passwd")).toBeNull();
    expect(store.open("not-a-sha")).toBeNull();
    const saved = store.save(Buffer.from("hello"), "notes.txt", "text/plain");
    expect(store.open(saved.id)?.mimeType).toBe("text/plain");
    expect(store.read(saved.id)?.toString()).toBe("hello");
  });

  it("prunes blobs that are no longer referenced", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-blob-"));
    const store = new BlobStore(root);
    const keep = store.save(Buffer.from("keep"), "keep.txt", "text/plain");
    const drop = store.save(Buffer.from("drop"), "drop.txt", "text/plain");
    expect(store.prune(new Set([keep.id]))).toBe(1);
    expect(store.open(drop.id)).toBeNull();
    expect(store.open(keep.id)).not.toBeNull();
  });

  it("treats a directory entry with the same prefix as missing", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-blob-"));
    const store = new BlobStore(root);
    const id = "a".repeat(64);
    writeFileSync(join(root, `${id}.txt`), "ok");
    expect(store.open(id)?.bytes).toBe(2);
  });
});
