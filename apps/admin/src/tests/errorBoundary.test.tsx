// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "@/app/AppErrorBoundary";

function Boom(): never {
  throw new Error("render exploded");
}

describe("AppErrorBoundary (X3)", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders its children while nothing throws", () => {
    render(
      <AppErrorBoundary>
        <p>Workspace</p>
      </AppErrorBoundary>,
    );
    expect(screen.getByText("Workspace")).toBeTruthy();
  });

  it("keeps a shell and a recovery path when a render error is thrown", () => {
    render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    );

    expect(
      screen.getByRole("heading", { name: "The dashboard stopped rendering" }),
    ).toBeTruthy();
    expect(screen.getByText(/still stored on this device/i)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reload the dashboard" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to routes" })).toBeTruthy();
  });
});
