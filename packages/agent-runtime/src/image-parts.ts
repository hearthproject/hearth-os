import { existsSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import type { AgentContentPart } from "./types.ts";

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".avif": "image/avif"
};

export interface ImageMetadata {
  mediaType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  tokens: number;
}

/** MIME type for a local image path, or null when the extension is not an image. */
export function imageMimeType(path: string): string | null {
  return IMAGE_MIME[extname(path).toLowerCase()] ?? null;
}

/**
 * Approximate vision tokens. A 512px tile costs 170 tokens and the base image
 * costs 85, matching the common high-detail accounting used by OpenAI-style
 * APIs. Unknown dimensions fall back to 1,024 tokens, which is conservative
 * enough to trigger compaction before a screenshot silently overflows.
 */
export function estimateImageTokens(width: number | null, height: number | null): number {
  if (!width || !height || width <= 0 || height <= 0) return 1_024;
  return 85 + Math.ceil(width / 512) * Math.ceil(height / 512) * 170;
}

export function imageDimensions(buffer: Buffer, mediaType: string): { width: number | null; height: number | null } {
  if (mediaType === "image/png" && buffer.length >= 24 && buffer.toString("ascii", 1, 4) === "PNG") {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (mediaType === "image/gif" && buffer.length >= 10) {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if (mediaType === "image/bmp" && buffer.length >= 26) {
    return { width: buffer.readInt32LE(18), height: Math.abs(buffer.readInt32LE(22)) };
  }
  if (mediaType === "image/webp" && buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF") {
    const kind = buffer.toString("ascii", 12, 16);
    if (kind === "VP8X") {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3)
      };
    }
    if (kind === "VP8 " && buffer.length >= 30) {
      return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
    }
  }
  if (mediaType === "image/jpeg" && buffer.length >= 4) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1] ?? -1;
      const length = buffer.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xc3 && offset + 9 <= buffer.length) {
        return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  return { width: null, height: null };
}

export function readImageMetadata(path: string): ImageMetadata | null {
  const mediaType = imageMimeType(path);
  if (!mediaType || !existsSync(path)) return null;
  const buffer = readFileSync(path);
  const { width, height } = imageDimensions(buffer, mediaType);
  return {
    mediaType,
    bytes: statSync(path).size,
    width,
    height,
    tokens: estimateImageTokens(width, height)
  };
}

/** Build a model-visible image part for an existing local file. */
export function imagePartFromFile(path: string, alt?: string): AgentContentPart | null {
  const metadata = readImageMetadata(path);
  if (!metadata) return null;
  return {
    type: "image",
    mediaType: metadata.mediaType,
    path,
    ...(alt ? { alt } : {}),
    ...(metadata.width ? { width: metadata.width } : {}),
    ...(metadata.height ? { height: metadata.height } : {}),
    tokens: metadata.tokens
  };
}

/** Build a model-visible image part for in-memory bytes, such as a rendered PDF page. */
export function imagePartFromBuffer(buffer: Buffer, mediaType: string, alt?: string): AgentContentPart {
  const { width, height } = imageDimensions(buffer, mediaType);
  return {
    type: "image",
    mediaType,
    data: buffer.toString("base64"),
    ...(alt ? { alt } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    tokens: estimateImageTokens(width, height)
  };
}
