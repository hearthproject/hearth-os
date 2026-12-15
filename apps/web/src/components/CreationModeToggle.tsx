import { useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api.ts";
import { usePluginModes } from "../lib/plugin-contributions.tsx";
import { CreationModeToggleView } from "./CreationModeToggleView.tsx";

/** Conversation-level capability mode switch wired to the plugin generation. */
export function CreationModeToggle(props: {
  conversationId: string | null;
  capabilityMode: string | undefined;
}) {
  const queryClient = useQueryClient();
  const modes = usePluginModes();

  const toggle = (next: "standard" | "creation") => {
    if (!props.conversationId) return;
    void api.updateConversationSettings(props.conversationId, { capabilityMode: next })
      .then(() => queryClient.invalidateQueries())
      .catch(() => undefined);
  };

  return (
    <CreationModeToggleView
      modes={modes}
      capabilityMode={props.capabilityMode}
      onToggle={toggle}
    />
  );
}
