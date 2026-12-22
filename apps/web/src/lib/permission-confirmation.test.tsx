import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmDangerPermission } from "./permission-confirmation.ts";

describe("danger permission confirmation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requires explicit confirmation before preserving a danger selection", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(confirmDangerPermission()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("完全权限"));
  });

  it("accepts the selection after confirmation", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    expect(confirmDangerPermission()).toBe(true);
  });
});
