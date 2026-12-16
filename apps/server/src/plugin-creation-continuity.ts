import type { HearthStore } from "@hearth/eventlog";
import type { PluginHost } from "./plugin-host.ts";
import type { HearthService } from "./service.ts";

/**
 * Wire creation-mode continuity: a committed self-modification advances the
 * task's pinned generation and queues a continuation so the next run starts with
 * the new capability.
 */
export function attachCreationContinuity(input: {
  pluginHost: PluginHost;
  service: HearthService;
  store: HearthStore;
}): void {
  const { pluginHost, service, store } = input;
  pluginHost.attachHooks({
    onSelfModificationApplied: (event) => {
      if (!event.taskId) return;
      service.updateTask(event.taskId, { generationId: event.generationId }, event.runId ?? undefined);
      const content = `能力已安装并激活（generation ${event.generationId}）。继续完成用户目标，可以直接使用新增的工具、触发器或界面贡献。`;
      const queued = store.listTaskFollowUps(event.taskId, "queued");
      if (!queued.some((item) => item.content === content)) {
        service.createTaskFollowUp(event.taskId, content, "queue", "plugin");
      }
      const envelope = store.appendEvent({
        type: "plugin.self_modified",
        taskId: event.taskId,
        runId: event.runId,
        payload: { ...event }
      });
      service.bus.publish(envelope);
    }
  });
}
