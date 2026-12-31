// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  configs: [] as {
    fare_config_id: string;
    label: string;
    is_active: boolean;
  }[],
  createFare: {
    mutateAsync: vi.fn(),
    isPending: false,
    error: { message: "The previous save was refused." } as {
      message: string;
    } | null,
    reset: vi.fn(),
  },
  updateFare: {
    mutateAsync: vi.fn(),
    isPending: false,
    error: null as { message: string } | null,
    reset: vi.fn(),
  },
  createRoute: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/features/fares/queries", () => ({
  useFareConfigsQuery: () => ({
    data: mocks.configs,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useCreateFareConfig: () => mocks.createFare,
  useUpdateFareConfig: () => mocks.updateFare,
}));

vi.mock("@/features/routes/useRouteQueries", () => ({
  useCreateRouteMutation: () => ({
    mutateAsync: mocks.createRoute,
    isPending: false,
  }),
}));

vi.mock("@/features/routes/FareConfigSelect", () => ({
  FareConfigSelect: () => null,
}));

import { FareConfigForm } from "@/features/fares/FareConfigForm";
import { NewRouteDialog } from "@/features/routes/NewRouteDialog";

beforeEach(() => {
  mocks.configs = [];
  mocks.createFare.error = { message: "The previous save was refused." };
  mocks.createFare.reset.mockClear();
  mocks.updateFare.reset.mockClear();
  mocks.createRoute.mockReset();
  mocks.createRoute.mockResolvedValue({ route_id: "route-new" });
});

afterEach(() => {
  cleanup();
});

describe("Fare surface state (RA-29/RA-30)", () => {
  it("clears a refusal left over from the previous open (RA-29)", () => {
    const { rerender } = render(
      <FareConfigForm open={false} onOpenChange={() => {}} />,
    );
    rerender(<FareConfigForm open onOpenChange={() => {}} />);

    expect(mocks.createFare.reset).toHaveBeenCalled();
    expect(mocks.updateFare.reset).toHaveBeenCalled();
  });

  it("allows the explicit No-fare-config choice on an empty catalogue (RA-30)", async () => {
    render(<NewRouteDialog open onOpenChange={() => {}} />);

    fireEvent.change(screen.getByLabelText("Route name"), {
      target: { value: "Route New" },
    });
    fireEvent.change(screen.getByLabelText("Short name"), {
      target: { value: "RN" },
    });

    expect(screen.queryByText(/no fare config exists yet/i)).toBeNull();
    const create = screen.getByRole("button", { name: /^Create$/ });
    expect(create.hasAttribute("disabled")).toBe(false);

    fireEvent.click(create);
    expect(mocks.createRoute).toHaveBeenCalledWith(
      expect.objectContaining({ fare_config_id: null }),
    );
  });
});
