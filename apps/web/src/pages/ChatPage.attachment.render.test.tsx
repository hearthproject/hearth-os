import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageAttachmentChip } from "./ChatPage.tsx";

describe("MessageAttachmentChip", () => {
  it("renders an image thumbnail and opens the preview target", () => {
    const onPreview = vi.fn();
    render(
      <MessageAttachmentChip
        attachment={{ id: "a".repeat(64), name: "desktop.png", mimeType: "image/png", bytes: 2048 }}
        onPreview={onPreview}
      />
    );
    const image = screen.getByRole("img", { name: "desktop.png" });
    expect(image.getAttribute("src")).toContain("/api/attachments/");
    fireEvent.click(screen.getByRole("button", { name: /desktop.png/ }));
    expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ name: "desktop.png", mimeType: "image/png" }));
  });

  it("renders a file icon for non-image attachments", () => {
    render(
      <MessageAttachmentChip
        attachment={{ id: "b".repeat(64), name: "notes.txt", mimeType: "text/plain", bytes: 512 }}
        onPreview={() => undefined}
      />
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("notes.txt")).toBeTruthy();
  });
});
