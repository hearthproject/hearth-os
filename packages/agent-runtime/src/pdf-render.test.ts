import { describe, expect, it } from "vitest";
import { renderPdfPage } from "./documents.ts";
import { imagePartFromBuffer } from "./image-parts.ts";

/** Minimal one-page PDF with a Helvetica text run, written with a real xref table. */
function makePdf(text: string): Uint8Array {
  const escaped = text.replace(/[\\()]/g, (character) => `\\${character}`);
  const stream = `BT /F1 18 Tf 20 100 Td (${escaped}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "ascii"));
}

describe("renderPdfPage", () => {
  it("renders a page to a PNG with bounded width", async () => {
    const rendered = await renderPdfPage(makePdf("Hello PDF"), 1, 1_440);
    expect(rendered.pageNumber).toBe(1);
    expect(rendered.pageCount).toBe(1);
    expect(rendered.width).toBe(600);
    expect(rendered.height).toBe(400);
    expect(rendered.buffer.subarray(1, 4).toString("ascii")).toBe("PNG");
  });

  it("builds an image part with dimensions and token estimate", () => {
    const part = imagePartFromBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), "image/png");
    expect(part.type).toBe("image");
    expect(part.type === "image" ? part.tokens : 0).toBeGreaterThan(0);
  });
});
