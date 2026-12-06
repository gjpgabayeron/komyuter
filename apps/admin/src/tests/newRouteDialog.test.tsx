// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: {
    mutateAsync: vi.fn(),
    isPending: false,
  },
  fareQuery: {
    data: [] as { fare_config_id: string; is_default: boolean }[],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  },
}));

vi.mock("@/features/routes/useRouteQueries", () => ({
  useCreateRouteMutation: () => mocks.create,
}));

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

vi.mock("@/features/auth/auth", () => ({
  useAuth: () => ({
    user: { id: "user-1", permissions: ["ROUTES_EDIT", "FARES_EDIT"] },
  }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { NewRouteDialog } from "@/features/routes/NewRouteDialog";

/** A host that can close and reopen the plate, as the page does. */
function Host({ open }: { open: boolean }) {
  return <NewRouteDialog open={open} onOpenChange={() => {}} />;
}

const nameField = () =>
  screen.getByLabelText(/route name/i) as HTMLInputElement;
const shortNameField = () =>
  screen.getByLabelText(/short name/i) as HTMLInputElement;

beforeEach(() => {
  mocks.create = { mutateAsync: vi.fn(), isPending: false };
  mocks.fareQuery = {
    data: [],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  };
});

afterEach(cleanup);

describe("the new route plate (L-22)", () => {
  it("starts empty again after an abandoned attempt", () => {
    const { rerender } = render(<Host open />);
    fireEvent.change(nameField(), { target: { value: "Mandurriao Loop" } });
    fireEvent.change(shortNameField(), { target: { value: "MDR" } });
    expect(nameField().value).toBe("Mandurriao Loop");

    // Closed without creating, then opened again: the typed identity belonged
    // to the abandoned attempt, not to the next Route.
    rerender(<Host open={false} />);
    rerender(<Host open />);

    expect(nameField().value).toBe("");
    expect(shortNameField().value).toBe("");
  });

  it("creates once when the form is submitted twice in flight", async () => {
    const state = { pending: false };
    let settle: (route: { route_id: string; name: string }) => void = () => {};
    mocks.create = {
      get isPending() {
        return state.pending;
      },
      mutateAsync: vi.fn(() => {
        state.pending = true;
        return new Promise<{ route_id: string; name: string }>(
          (resolve) => (settle = resolve),
        );
      }),
    } as unknown as typeof mocks.create;
    const { rerender } = render(<Host open />);
    fireEvent.change(nameField(), { target: { value: "Mandurriao Loop" } });
    fireEvent.change(shortNameField(), { target: { value: "MDR" } });

    const form = nameField().closest("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(mocks.create.mutateAsync).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle({ route_id: "route-1", name: "Mandurriao Loop" });
    });
    rerender(<Host open />);
  });
});
