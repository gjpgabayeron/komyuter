// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FocusPlate } from "@/features/routes/properties/FocusPlate";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";

const overview = vi.hoisted(() => ({
  stops: 3,
}));

vi.mock("@/features/routes/useRouteQueries", () => ({
  useRoutesQuery: () => ({
    data: [
      {
        route_id: ROUTE_ID,
        name: "Route One",
        short_name: "R1",
        is_active: true,
        direction_count: 2,
      },
    ],
    isLoading: false,
    isError: false,
  }),
  useOverviewQuery: () => ({
    data: [
      {
        route_id: ROUTE_ID,
        stops: Array.from({ length: overview.stops }, (_, index) => ({
          stop_id: `stop-${index}`,
          location: [122.5, 10.7],
        })),
      },
    ],
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/features/auth/useCapabilities", () => ({
  useWorkspaceAccess: () => ({ readOnly: true }),
}));

afterEach(() => {
  cleanup();
  overview.stops = 3;
});

describe("FocusPlate overview data (P5)", () => {
  it("renders the stop count from the live overview query", () => {
    render(<FocusPlate routeId={ROUTE_ID} />);

    expect(screen.getByText("Stops").parentElement?.textContent).toContain("3");
  });

  it("follows new overview data instead of the count it first read", () => {
    const { rerender } = render(<FocusPlate routeId={ROUTE_ID} />);
    expect(screen.getByText("Stops").parentElement?.textContent).toContain("3");

    overview.stops = 7;
    rerender(<FocusPlate routeId={ROUTE_ID} />);

    expect(screen.getByText("Stops").parentElement?.textContent).toContain("7");
  });
});
