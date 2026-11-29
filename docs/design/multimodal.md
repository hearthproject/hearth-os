# Multimodal content parts

Status: image evidence works end to end — chat upload, blob storage, model protocols, tool screenshots, PDF page rendering, compaction accounting and web thumbnails. Real model quality is not benchmarked here; see "Limits".

## Model

`AgentMessage` keeps `content: string` as the canonical text field and adds optional `parts`:

```ts
type AgentContentPart =
  | { type: "text"; text: string }
  | {
      type: "image";
      mediaType: string;
      path?: string;
      data?: string;
      alt?: string;
      width?: number;
      height?: number;
      tokens?: number;
    }
  | { type: "file"; mediaType: string; path: string; name?: string };
```

Images carry either a local `path` (read when the request is built) or base64 `data`. The additive shape avoids rewriting call sites that only need text. A tool can attach a screenshot without embedding base64 in the transcript text.

`width`, `height` and `tokens` are metadata. `estimateImageTokens` uses the common high-detail formula:

```text
85 + ceil(width / 512) * ceil(height / 512) * 170
```

A 1920×1080 screenshot is 2,125 tokens. Images with unknown dimensions fall back to 1,024 tokens. The fallback is deliberately conservative so compaction triggers before a screenshot silently overflows the context window.

Tool results expose the same optional `parts`. The runtime copies them into the `tool` message and the journal, so replay and resume keep the evidence.

## Producers

| Producer | Image | Notes |
| --- | --- | --- |
| `capture_screen` | `desktop.png` | Full desktop; path part with dimensions and tokens |
| `browser_screenshot` | `browser-screenshots/page-*.png` | Viewport or full page; path part |
| `render_pdf_page` | PNG data part | Renders one PDF page at a bounded width (default 1,440, max 2,048); works for scanned PDFs with no text layer |
| Chat upload | blob URL | `POST /api/attachments` stores a content-addressed blob and the message carries an image part |

`read_document` still extracts the text layer and is the cheap path for born-digital PDFs. `render_pdf_page` is the fallback for scans, charts and layout questions.

Images are read by the server only when constructing the model request, so the journal never stores a second byte copy. Page rendering happens in memory and returns a base64 data part; it does not write a file.

## Blob store

Chat uploads use a content-addressed store:

- id is the SHA-256 of the bytes, so the same image uploaded twice is stored once;
- the original basename extension is preserved for `content-type` detection;
- `GET /api/blobs/:id` and `GET /api/attachments/:id` serve the same bytes with `immutable` caching and `nosniff`;
- only 64-character lowercase hex ids are accepted, and path traversal is rejected before touching disk;
- `prune(referencedIds)` removes unreferenced blobs. The caller supplies the live id set; there is no implicit orphan sweep.

HTML, SVG, XML and JavaScript attachments are served as `text/plain`. Uploaded markup is evidence, never executable content.

## Protocol mapping

| Protocol | User image | Tool image |
| --- | --- | --- |
| OpenAI Chat | `image_url` data URL | tool text message plus a user image message |
| OpenAI Responses | `input_image` | `function_call_output` array with `input_text` + `input_image` |
| Anthropic Messages | `image` block with `source.base64` | `tool_result` content blocks |
| Gemini | `inlineData` part | function response plus a user `inlineData` part |

Paths and data parts both become a base64 data URL at request construction. A model that rejects image content gets a text-only request rather than a failed turn; the tool text still names the file and its dimensions.

## Context budget

`estimateMessageTokens` counts image `tokens` alongside text. When compaction runs, old image parts are summarized like other old tool output; recent messages keep their parts. Compaction never silently drops an image without leaving a text placeholder, so a resumed session can tell that evidence existed.

## Web rendering

- Chat bubbles render image attachments as thumbnails; clicking opens the workspace preview panel.
- The workspace panel lists attachments and artifacts with a shared preview target.
- Alt text is the attachment name, so screen readers and failed loads still identify the image.
- Tool result images are served from the task artifact or blob route; the browser never receives a raw local path.

## Privacy and failure modes

- Local paths in image parts are server-side. A client-supplied path must be authorized before it reaches the model adapter.
- Images may contain personal data, credentials or customer records. Redaction applies to text, not pixels; do not upload a screenshot that the task does not need.
- A missing or unreadable image file degrades to a text note; it does not crash the turn.
- Unsupported formats are not guessed from the extension: the file is treated as a normal attachment.
- Oversized images are bounded by the producer (`render_pdf_page` width cap). Chat uploads are bounded by the existing attachment size limit.
- Blob GC is caller-driven. A deployment that never passes a live id set accumulates blobs until the disk limit is hit.
- The journal stores parts, not bytes, so a deleted blob or artifact leaves an unresolvable reference. The UI must show an unavailable state rather than a broken image.
- A model without vision support receives text only. Accuracy claims for screenshots require a real vision model run; this repository only tests request shape and token accounting.
