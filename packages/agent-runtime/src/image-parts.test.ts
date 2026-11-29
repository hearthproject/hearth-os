import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { estimateImageTokens, imageDimensions, imagePartFromFile, readImageMetadata } from "./image-parts.ts";

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("image parts", () => {
  it("reads PNG dimensions and estimates vision tokens", () => {
    const buffer = Buffer.from(PNG_1X1, "base64");
    expect(imageDimensions(buffer, "image/png")).toEqual({ width: 1, height: 1 });
    expect(estimateImageTokens(1, 1)).toBe(255);
    expect(estimateImageTokens(null, null)).toBe(1_024);
    expect(estimateImageTokens(1920, 1080)).toBe(85 + 4 * 3 * 170);
  });

  it("builds a model part from a local file", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-image-"));
    const path = join(root, "pixel.png");
    writeFileSync(path, Buffer.from(PNG_1X1, "base64"));
    expect(readImageMetadata(path)).toMatchObject({ mediaType: "image/png", width: 1, height: 1, tokens: 255 });
    expect(imagePartFromFile(path, "像素")).toMatchObject({
      type: "image",
      mediaType: "image/png",
      path,
      alt: "像素",
      width: 1,
      height: 1,
      tokens: 255
    });
    expect(imagePartFromFile(join(root, "missing.png"))).toBeNull();
    expect(imagePartFromFile(join(root, "notes.txt"))).toBeNull();
  });
});
