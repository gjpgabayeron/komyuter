/* eslint-disable react-refresh/only-export-components -- test utility, not app code */
import type { ReactNode } from "react";
import { render, type RenderResult } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";
import { useDetourStore } from "@/features/detours/detourStore";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";
import { usePlottingStore } from "@/lib/plottingStore";
import {
  RouteWorkspaceProvider,
  useRouteWorkspace,
} from "@/features/routes/workspace/RouteWorkspaceProvider";
import type { RouteDetail } from "@/features/routes/routesApi";

/**
 * A mutable control surface for the Route Workspace provider tests.
 *
 * Every dependency the provider reaches outside React (auth identity, the
 * route queries, the detour/restriction save hooks, the network and the toast
 * host) is replaced here, so a test can set the workspace's *inputs* and read
 * its *outputs* through `useRouteWorkspace()` without touching a browser, a
 * database or a MapLibre instance.
 */
const mocks = vi.hoisted(() => {
  const noop = (): void => undefined;
  const toast = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  });

  return {
    toast,
    authUser: {
      userId: "user-1",
      email: "admin@komyuter.ph",
      name: "Ana",
      role: { roleId: "role-1", name: "Administrator" },
      isSuperAdmin: false,
      permissions: ["ROUTES_EDIT"],
      mustChangePassword: false,
    } as Record<string, unknown>,
    routeQuery: {
      isPending: false,
      isError: false,
      data: null as RouteDetail | null,
    },
    routesQuery: {
      isLoading: false,
      isError: false,
      data: [] as Array<{ route_id: string; name: string }>,
    },
    saveDirection: vi.fn(),
    replaceDirection: vi.fn(),
    updateRoute: vi.fn(),
    createRoute: vi.fn(),
    deleteRoute: vi.fn(),
    getRoute: vi.fn(),
    saveDetour: vi.fn(async () => true),
    saveRestriction: vi.fn(async () => true),
    noop,
  };
});

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/features/auth/auth", () => ({
  useAuth: () => ({
    status: "authenticated",
    user: mocks.authUser,
    sessionExpired: false,
    accessRevoked: false,
    retrying: false,
    signIn: mocks.noop,
    signOut: mocks.noop,
    retry: mocks.noop,
    refreshUser: mocks.noop,
    changeOwnPassword: mocks.noop,
  }),
}));

vi.mock("@/features/routes/useRouteQueries", () => ({
  useRouteQuery: () => mocks.routeQuery,
  useRoutesQuery: () => mocks.routesQuery,
  useSaveDirectionMutation: () => ({
    mutateAsync: mocks.saveDirection,
    isPending: false,
  }),
  useReplaceDirectionMutation: () => ({
    mutateAsync: mocks.replaceDirection,
    isPending: false,
  }),
  useCreateRouteMutation: () => ({
    mutateAsync: mocks.createRoute,
    isPending: false,
  }),
  useUpdateRouteMutation: () => ({
    mutateAsync: mocks.updateRoute,
    isPending: false,
  }),
  useDeleteRouteMutation: () => ({
    mutateAsync: mocks.deleteRoute,
    isPending: false,
  }),
}));

vi.mock("@/features/fares/queries", () => ({
  useFareConfigsQuery: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock("@/features/detours/useDetourSave", () => ({
  useDetourSave: () => ({
    saveDetour: mocks.saveDetour,
    saving: false,
  }),
}));

vi.mock("@/features/restrictions/useRestrictionSave", () => ({
  useRestrictionSave: () => ({
    saveRestriction: mocks.saveRestriction,
    saving: false,
  }),
}));

vi.mock("@/features/routes/routesApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/routes/routesApi")>();
  return {
    ...actual,
    getRoute: mocks.getRoute,
  };
});

/** Reset every workspace store and mock to its empty, signed-in, clean state. */
export function workspaceMocks() {
  return mocks;
}

export function resetWorkspaceHarness(): void {
  usePlottingStore.getState().reset();
  usePlottingStore.setState({ conflictPreview: null });
  useDetourStore.setState({ open: false });
  useRestrictionStore.getState().reset();
  mocks.routeQuery.data = null;
  mocks.routeQuery.isPending = false;
  mocks.routeQuery.isError = false;
  mocks.routesQuery.data = [];
  mocks.authUser.permissions = ["ROUTES_EDIT"];
  mocks.authUser.mustChangePassword = false;
  mocks.routesQuery.isLoading = false;
  mocks.routesQuery.isError = false;
  mocks.saveDirection.mockReset();
  mocks.replaceDirection.mockReset();
  mocks.updateRoute.mockReset();
  mocks.createRoute.mockReset();
  mocks.deleteRoute.mockReset();
  mocks.getRoute.mockReset();
  mocks.saveDetour.mockReset();
  mocks.saveDetour.mockResolvedValue(true);
  mocks.saveRestriction.mockReset();
  mocks.saveRestriction.mockResolvedValue(true);
  mocks.toast.mockReset();
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
}

export interface HarnessOptions {
  /** The route address to mount at; `null` mounts the overview. */
  path?: string | null;
  children?: ReactNode;
}

function Probe(): ReactNode {
  const { uiState, hasRoute, showSave, saving } = useRouteWorkspace();
  return (
    <div
      data-testid="probe"
      data-ui-state={uiState}
      data-has-route={String(hasRoute)}
      data-show-save={String(showSave)}
      data-saving={String(saving)}
    />
  );
}

/** Mount the real provider with every outside dependency stubbed. */
export function renderWorkspaceHarness(
  options: HarnessOptions = {},
): RenderResult {
  const path = options.path ?? "/routes";
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/routes/*"
          element={
            <RouteWorkspaceProvider>
              {options.children ?? <Probe />}
            </RouteWorkspaceProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}
