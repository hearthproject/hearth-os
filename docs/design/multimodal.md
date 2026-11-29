# Multimodal content parts

Status: image evidence supported end to end for model calls; chat upload and artifact rendering are follow-ups.

## Model

`AgentMessage` keeps `content: string` as the canonical text field and adds optional `parts`:

```ts
type AgentContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; path?: string; data?: string; alt?: string }
  | { type: "file"; mediaType: string; path: string; name?: string };
```

Images may carry either a local `path` (read when the request is built) or base64 `data`. This additive shape avoids rewriting the 100+ call sites that only need text, while still letting a tool attach a screenshot without stuffing base64 into the transcript text.

Tool results expose the same optional `parts`. The runtime copies them into the `tool` message and the journal, so replay and resume keep the evidence.

## Protocol mapping

| Protocol | User image | Tool image |
| --- | --- | --- |
| OpenAI Chat | `image_url` data URL | tool text message plus a user image message |
| OpenAI Responses | `input_image` | `function_call_output` array with `input_text` + `input_image` |
| Anthropic Messages | `image` block with `source.base64` | `tool_result` content blocks |
| Gemini | `inlineData` part | function response plus a user `inlineData` part |

`capture_screen` is the first producer: it saves `desktop.png` and returns an image part pointing at the file. The server reads the file only when constructing the model request, so the journal never stores a second copy.

## Boundaries

- `path` parts are read by the server process; a client-supplied path must be authorized before it reaches the model adapter.
- Image bytes are not counted by the text-only compaction estimator yet. Very large screenshots can therefore exceed the context window.
- The web timeline still renders text output; it does not inline the image part.
- Chat attachment upload is not wired into task input. Only tool-produced evidence is covered today.
