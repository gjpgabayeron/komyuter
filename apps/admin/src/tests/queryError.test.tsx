// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryError } from "@/components/shared/QueryError";

describe("QueryError (X1)", () => {
  afterEach(cleanup);

  it("renders a failure, not an empty list, and offers Retry", () => {
    const retry = vi.fn();
    render(
      <QueryError
        title="Could not load alternative routes."
        description="The list below is unknown, not empty."
        onRetry={retry}
      />,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Could not load alternative routes.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("renders without a retry control when none is supplied", () => {
    render(<QueryError compact title="Could not load routes." />);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
