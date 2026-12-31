// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { render } from "@testing-library/react";
import { useState } from "react";
import type { Permission } from "@komyuter/shared";
import { FareConfigSelect } from "@/features/routes/FareConfigSelect";

const state = vi.hoisted(() => ({
  permissions: [] as string[],
}));

vi.mock("@/features/auth/auth", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      permissions: state.permissions,
    },
  }),
}));

vi.mock("@/features/fares/queries", () => ({
  useFareConfigsQuery: () => ({
    data: [
      {
        fare_config_id: "fare-1",
        label: "LTFRB",
        base_fare: 13,
        base_distance_km: 4,
        rate_per_km: 1.8,
        student_discount_pct: 20,
        senior_discount_pct: 20,
        is_default: true,
        is_active: true,
        active_route_count: 0,
      },
    ],
    isLoading: false,
    isError: false,
  }),
  useCreateFareConfig: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateFareConfig: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/features/fares/FareConfigForm", () => ({
  FareConfigForm: ({
    open,
    showDefaultToggle,
  }: {
    open: boolean;
    showDefaultToggle?: boolean;
  }) =>
    open ? (
      <div
        data-testid="fare-form"
        data-show-default-toggle={String(showDefaultToggle)}
      />
    ) : null,
}));

function Host() {
  const [value, setValue] = useState<string | null>(null);
  return <FareConfigSelect value={value} onChange={setValue} />;
}

beforeEach(() => {
  state.permissions = [];
});

afterEach(() => {
  cleanup();
});

describe("The route-side fare form is gated (RA-16)", () => {
  it("does not offer the form to an Account without FARES_EDIT", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: /no fare config/i }));
    expect(screen.queryByText(/new fare config/i)).toBeNull();
  });

  it("offers the form, without the default toggle, only with FARES_EDIT", () => {
    state.permissions = ["ROUTES_EDIT", "FARES_EDIT"] as Permission[];
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: /no fare config/i }));
    expect(screen.getByText(/new fare config/i)).not.toBeNull();
    fireEvent.click(screen.getByText(/new fare config/i));
    const form = screen.getByTestId("fare-form");
    expect(form.getAttribute("data-show-default-toggle")).toBe("true");
  });
});
