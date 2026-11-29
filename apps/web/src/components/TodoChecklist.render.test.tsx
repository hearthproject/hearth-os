import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TodoChecklist } from "./TodoChecklist.tsx";

describe("TodoChecklist render harness", () => {
  it("renders the summary and every todo item", () => {
    render(
      <TodoChecklist
        todos={[
          { id: "1", content: "读取 spec", status: "completed" },
          { id: "2", content: "实现 verifier", status: "in_progress" }
        ]}
      />
    );

    expect(screen.getByText("1 out of 2 tasks completed")).toBeInTheDocument();
    expect(screen.getByText("读取 spec")).toBeInTheDocument();
    expect(screen.getByText("实现 verifier")).toBeInTheDocument();
  });
});
