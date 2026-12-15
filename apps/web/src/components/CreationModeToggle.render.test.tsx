import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PluginModeView } from "../lib/api.ts";
import { CreationModeToggleView } from "./CreationModeToggleView.tsx";

const MODES: PluginModeView[] = [
  {
    id: "standard",
    displayName: "标准模式",
    description: "standard",
    selfModification: false,
    riskLevel: "low",
    pluginId: "hearth.mode.standard"
  },
  {
    id: "creation",
    displayName: "创造模式",
    description: "creation",
    selfModification: true,
    riskLevel: "high",
    pluginId: "hearth.mode.creation"
  }
];

describe("CreationModeToggleView", () => {
  it("switches from standard to creation", () => {
    const onToggle = vi.fn();
    render(<CreationModeToggleView modes={MODES} capabilityMode="standard" onToggle={onToggle} />);
    const button = screen.getByRole("button", { name: /标准模式/ });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledWith("creation");
    expect(screen.queryByText(/改造 Hearth 自身/)).toBeNull();
  });

  it("marks creation mode and offers the way back", () => {
    const onToggle = vi.fn();
    render(<CreationModeToggleView modes={MODES} capabilityMode="creation" onToggle={onToggle} />);
    const button = screen.getByRole("button", { name: /创造模式/ });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/改造 Hearth 自身/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledWith("standard");
  });

  it("disables the switch when the profile did not install creation mode", () => {
    const onToggle = vi.fn();
    render(<CreationModeToggleView modes={[MODES[0]!]} capabilityMode="standard" onToggle={onToggle} />);
    const button = screen.getByRole("button", { name: /标准模式/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onToggle).not.toHaveBeenCalled();
  });
});
