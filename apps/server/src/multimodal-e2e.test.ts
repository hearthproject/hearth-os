import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import {
  imagePartFromFile,
  replayJournalMessages,
  runAgent,
  type AgentMessage,
  type AgentTool
} from "@hearth/agent-runtime";
import { buildServer } from "./app.ts";
import { streamAgentTurn } from "./model-agent.ts";
import type { ModelSettings } from "./model-settings.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("multimodal end to end", () => {
  let root: string;
  let store: HearthStore;
  let server: Server | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "hearth-mm-e2e-"));
    store = new HearthStore(":memory:");
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      server = null;
    }
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("uploads an image, sends it to the model, persists a tool image and replays after restart", async () => {
    const app = await buildServer({
      store,
      serveWeb: false,
      modelSettingsPath: join(root, "settings.json"),
      attachmentRoot: join(root, "files")
    });
    const form = new FormData();
    form.append("file", new Blob([Buffer.from(PNG, "base64")], { type: "image/png" }), "upload.png");
    const request = new Request("http://localhost/api/attachments", { method: "POST", body: form });
    const uploaded = await app.inject({
      method: "POST",
      url: "/api/attachments",
      headers: { "content-type": request.headers.get("content-type") ?? "" },
      payload: Buffer.from(await request.arrayBuffer())
    });
    expect(uploaded.statusCode, uploaded.body).toBe(200);
    const attachment = uploaded.json().attachments[0] as { id: string; name: string; mimeType: string };
    const blob = await app.inject({ method: "GET", url: `/api/blobs/${attachment.id}` });
    expect(blob.statusCode).toBe(200);
    expect(blob.headers["content-type"]).toContain("image/png");
    const uploadPath = join(root, "files", `${attachment.id}.png`);
    await app.close();

    const bodies: any[] = [];
    server = createServer(async (incoming, response) => {
      let raw = "";
      for await (const chunk of incoming) raw += chunk;
      const body = raw ? JSON.parse(raw) as any : {};
      bodies.push(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (bodies.length === 1) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_screen", function: { name: "screen_capture", arguments: "{}" } }] } }] })}\n\n`);
        response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\n`);
      } else {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "已看到上传图和截图。" } }] })}\n\n`);
        response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 6 } })}\n\n`);
      }
      response.end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no fake model address");
    const origin = `http://127.0.0.1:${address.port}`;
    const settings: ModelSettings = {
      providerId: "custom",
      providerName: "Fake",
      protocol: "openai-chat",
      baseUrl: `${origin}/v1`,
      model: "fake-model",
      contextWindowTokens: 128_000,
      maxOutputTokens: 8_000,
      apiKey: "test-key",
      updatedAt: null
    };

    const screenTool: AgentTool = {
      definition: {
        name: "screen_capture",
        description: "Capture the desktop and return an image part.",
        parameters: { type: "object", properties: {}, additionalProperties: false }
      },
      async execute() {
        const part = imagePartFromFile(uploadPath, "桌面截图");
        return {
          content: "桌面截图已保存",
          ...(part ? { parts: [part] } : {})
        };
      }
    };

    const toolDefinitions = [screenTool.definition];
    const result = await runAgent({
      model: (messages: AgentMessage[], tools, onDelta, signal) =>
        streamAgentTurn(settings, messages, tools, onDelta, { signal }),
      modelId: "fake-model",
      tools: [screenTool],
      goal: "看一下这张图并截屏确认",
      initialUserParts: [imagePartFromFile(uploadPath, "用户上传图片")!],
      systemPrompt: "You are a test agent.",
      budget: { maxTurns: 3, maxToolCalls: 2, maxTokens: 10_000 },
      permissions: {
        readRoots: [root],
        writeRoots: [join(root, "files")],
        networkHosts: [],
        networkMode: "deny",
        tools: ["screen_capture"],
        profile: "workspace",
        sandboxMode: "workspace-write",
        approvalMode: "workspace",
        fullAccess: false
      },
      workspaceRoot: root,
      outDir: join(root, "out"),
      journal: { path: join(root, "run.jsonl"), fsync: true },
      checkpointPolicy: { everyTurns: 1 },
      maxParallelTools: 1,
      toolTimeoutMs: 5_000
    });
    expect(result.status).toBe("completed");
    expect(result.messages.some((message) => message.role === "tool" && (message.parts ?? []).some((part) => part.type === "image"))).toBe(true);
    expect(bodies).toHaveLength(2);
    const firstUser = bodies[0].messages.find((message: any) => message.role === "user");
    expect(JSON.stringify(firstUser.content)).toContain("image_url");
    const secondHasToolImage = bodies[1].messages.some((message: any) => JSON.stringify(message.content).includes("image_url"));
    expect(secondHasToolImage).toBe(true);
    expect(toolDefinitions).toHaveLength(1);

    const replay = replayJournalMessages([], join(root, "run.jsonl"));
    const messages = replay.messages;
    const persistedTool = messages.find((message) => message.role === "tool" && (message.parts ?? []).some((part) => part.type === "image"));
    expect(persistedTool).toBeTruthy();
  }, 30_000);
});
