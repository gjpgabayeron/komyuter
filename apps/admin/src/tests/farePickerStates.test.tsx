// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { Permission } from "@komyuter/shared";
import { FareConfigSelect } from "@/features/routes/FareConfigSelect";

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  refetch: vi.fn(),
  fareQuery: {} as {
    data?: unknown[];
    isLoading: boolean;
    isError: boolean;
    refetch: () => void;
  },
}));

vi.mock("@/features/auth/auth", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      permissions: mocks.permissions,
    },
  }),
}));

// T6: the real `FareConfigForm` renders inside the picker, so only the query
// layer is faked — its states are what this file is about.
vi.mock("@/features/fares/queries", () => ({
  useFareConfigsQuery: () => mocks.fareQuery,
  useCreateFareConfig: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    reset: vi.fn(),
  }),
  useUpdateFareConfig: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    reset: vi.fn(),
  }),
}));

const LTFRB = {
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
};

function Host({ disabled }: { disabled?: boolean }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <FareConfigSelect value={value} onChange={setValue} disabled={disabled} />
  );
}

function openPicker(): void {
  fireEvent.click(screen.getByRole("button", { name: /no fare config/i }));
}

beforeEach(() => {
  mocks.permissions = [];
  mocks.refetch.mockClear();
  mocks.fareQuery = {
    data: [LTFRB],
    isLoading: false,
    isError: false,
    refetch: mocks.refetch,
  };
});

afterEach(() => {
  cleanup();
});

describe("Fare-config picker states (T6)", () => {
  it("keeps the trigger disabled when the route is locked", () => {
    render(<Host disabled />);
    const trigger = screen.getByRole("button", { name: /no fare config/i });
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(trigger);
    expect(screen.queryByLabelText(/search fare configs/i)).toBeNull();
  });

  it("surfaces a load failure inside the popup and retries from there", () => {
    mocks.fareQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: mocks.refetch,
    };
    render(<Host />);
    openPicker();

    expect(
      screen.getByText(/could not load fare configurations/i),
    ).not.toBeNull();
    // A failed load must not offer to create a config behind a broken list.
    expect(screen.queryByText(/no matches/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });

  it("opens the real fare form for an Account that may create one", () => {
    mocks.permissions = ["ROUTES_EDIT", "FARES_EDIT"] as Permission[];
    render(<Host />);
    openPicker();
    fireEvent.click(screen.getByText(/new fare config/i));

    // The real form, not a stand-in: title, description and its first field.
    expect(screen.getByText(/new fare configuration/i)).not.toBeNull();
    expect(screen.getByText(/fares follow the ltfrb formula/i)).not.toBeNull();
    expect(screen.getByLabelText(/^label$/i)).not.toBeNull();
    // A FARES_EDIT Account also gets the default toggle; ROUTES_EDIT alone
    // does not (RA-16).
    expect(screen.getByText(/set as default/i)).not.toBeNull();
  });

  it("does not offer the form without FARES_EDIT", () => {
    mocks.permissions = ["ROUTES_EDIT"] as Permission[];
    render(<Host />);
    openPicker();
    expect(screen.queryByText(/new fare config/i)).toBeNull();
  });
});
