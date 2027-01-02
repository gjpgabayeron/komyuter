/* eslint-disable react-refresh/only-export-components -- test utility, not app code */
import { useEffect } from "react";
import type { ReactNode } from "react";
import { render, type RenderResult } from "@testing-library/react";
import {
  BrowserRouter,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useParams,
} from "react-router-dom";
import { vi } from "vitest";
import {
  resetDetourUi,
  resetRestrictionEditor,
  resetSessionStore,
} from "@/features/routes/workspace/editing";
import { useDetourPreviewStore } from "@/features/detours/detourPreview";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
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
    warning: vi.fn(),
    dismiss: vi.fn(),
  });

  return {
    toast,
    authUser: {
      id: "user-1",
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
    snapPreview: vi.fn(),
    saveDetour: vi.fn(
      async (
        baseVersion: number,
      ): Promise<{
        ok: true;
        directionVersion: number;
        restrictionWarnings?: string[];
      }> => ({
        ok: true as const,
        directionVersion: baseVersion,
      }),
    ),
    saveRestriction: vi.fn(
      async (
        baseVersion: number,
      ): Promise<{
        ok: true;
        directionVersion: number;
        restrictionWarnings?: string[];
      }> => ({
        ok: true as const,
        directionVersion: baseVersion,
      }),
    ),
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
  useCreateFareConfig: () => ({ mutateAsync: mocks.noop, isPending: false }),
  useUpdateFareConfig: () => ({ mutateAsync: mocks.noop, isPending: false }),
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
    snapPreview: mocks.snapPreview,
  };
});

/** Reset every workspace store and mock to its empty, signed-in, clean state. */
export function workspaceMocks() {
  return mocks;
}

export function resetWorkspaceHarness(): void {
  usePlottingStore.getState().reset();
  usePlottingStore.setState({ conflictPreview: null });
  resetDetourUi(false);
  useDetourPreviewStore.getState().hide();
  resetRestrictionEditor();
  resetSessionStore();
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
  mocks.snapPreview.mockReset();
  mocks.saveDetour.mockReset();
  mocks.saveDetour.mockImplementation(async (baseVersion: number) => ({
    ok: true as const,
    directionVersion: baseVersion,
  }));
  mocks.saveRestriction.mockReset();
  mocks.saveRestriction.mockImplementation(async (baseVersion: number) => ({
    ok: true as const,
    directionVersion: baseVersion,
  }));
  mocks.toast.mockReset();
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
  mocks.toast.warning.mockReset();
}

export interface HarnessOptions {
  /** The route address to mount at; `null` mounts the overview. */
  path?: string | null;
  children?: ReactNode;
  /** Use the real History API so the patched pushState is exercised (RA-09). */
  browser?: boolean;
}

export type CapturedWorkspace = ReturnType<typeof useRouteWorkspace>;

/**
 * Exposes the live workspace value to tests that need to call a handler with
 * an offer captured earlier. Tests consume the hook through the harness so the
 * harness's `vi.mock` registrations are in force; a direct provider import
 * evaluates the real auth module first and fails with "useAuth must be used
 * within an AuthProvider".
 */
export function WorkspaceCapture({
  onValue,
}: {
  onValue: (value: CapturedWorkspace) => void;
}) {
  const value = useRouteWorkspace();
  useEffect(() => {
    onValue(value);
  }, [onValue, value]);
  return null;
}

export function Probe(): ReactNode {
  const {
    uiState,
    hasRoute,
    showSave,
    saving,
    saveAll,
    justSaved,
    saveHalf,
    conflict,
    restrictionWarnings,
    draftOffers,
    onLoadLatest,
    openNewRoute,
    requestCloseEdit,
  } = useRouteWorkspace();
  const location = useLocation();
  const params = useParams();
  return (
    <div
      data-testid="probe"
      data-ui-state={uiState}
      data-has-route={String(hasRoute)}
      data-show-save={String(showSave)}
      data-saving={String(saving)}
      data-just-saved={String(justSaved)}
      data-save-half={saveHalf ?? ""}
      data-conflict={String(conflict)}
      data-restriction-warnings={restrictionWarnings.length}
      data-draft-offers={draftOffers.length}
      data-pathname={location.pathname}
      data-route-param={params.routeId ?? ""}
    >
      <button data-testid="save" onClick={() => void saveAll()}>
        Save
      </button>
      <button data-testid="load-latest" onClick={onLoadLatest}>
        Open load latest
      </button>
      <button data-testid="new-route" onClick={openNewRoute}>
        New route
      </button>
      <button data-testid="close-edit" onClick={() => requestCloseEdit()}>
        Close edit
      </button>
    </div>
  );
}

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";

const attribution = { userId: "user-1", name: "Ana" };

/** A Route Detail with one active base Direction, as the detail query returns it. */
export function routeDetailFixture(version = 3): RouteDetail {
  return {
    route_id: ROUTE_ID,
    name: "Route One",
    short_name: "R1",
    color: "#118ab2",
    is_active: true,
    fare_config_id: null,
    version,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by: attribution,
    updated_by: attribution,
    directions: [
      {
        direction_id: DIRECTION_ID,
        route_id: ROUTE_ID,
        label: "To Two",
        base_polyline: {
          type: "LineString",
          coordinates: [
            [121, 14],
            [121.005, 14.005],
            [121.01, 14.01],
          ],
        },
        origin_stop_id: "s1",
        destination_stop_id: "s2",
        is_active: true,
        version,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        created_by: attribution,
        updated_by: attribution,
        stops: [],
        detours: [],
        restrictions: [],
      },
    ],
  };
}

/** The two-stop saved Direction a create/replace response answers with. */
export function savedDirectionFixture(version = 4) {
  const polyline = {
    type: "LineString" as const,
    coordinates: [
      [121, 14],
      [121.005, 14.005],
      [121.01, 14.01],
    ] as Array<[number, number]>,
  };
  const stops = [
    {
      stop_id: "s1",
      direction_id: DIRECTION_ID,
      name: "One",
      stop_order: 1,
      type: "waiting_area",
      location: { type: "Point", coordinates: [121, 14] },
      is_guaranteed_service: true,
      landmark_hint: null,
      notes: null,
      created_by: attribution,
      updated_by: attribution,
    },
    {
      stop_id: "s2",
      direction_id: DIRECTION_ID,
      name: "Two edited",
      stop_order: 2,
      type: "waiting_area",
      location: { type: "Point", coordinates: [121.01, 14.01] },
      is_guaranteed_service: true,
      landmark_hint: null,
      notes: null,
      created_by: attribution,
      updated_by: attribution,
    },
  ];
  return {
    direction_id: DIRECTION_ID,
    route_id: ROUTE_ID,
    label: "To Two edited",
    base_polyline: polyline,
    origin_stop_id: "s1",
    destination_stop_id: "s2",
    is_active: true,
    version,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by: attribution,
    updated_by: attribution,
    stops,
    return_direction: null,
    restriction_warnings: [],
  };
}

/**
 * Put the store in the state the RouteList seed would produce for an open
 * Route with one active Direction, then make it dirty through a real edit.
 */
export function seedDirtyDirection(): void {
  const store = usePlottingStore.getState();
  store.openRoute(ROUTE_ID);
  store.setDirectionId(DIRECTION_ID);
  store.setStops(
    [
      {
        id: "s1",
        name: "One",
        type: "waiting_area",
        location: [121, 14],
      },
      {
        id: "s2",
        name: "Two",
        type: "waiting_area",
        location: [121.01, 14.01],
      },
    ],
    {
      type: "LineString",
      coordinates: [
        [121, 14],
        [121.005, 14.005],
        [121.01, 14.01],
      ],
    },
  );
  // RA-01: the baseline is one tuple — content plus the version the fixture
  // says that content came from.
  const seedVersion =
    workspaceMocks().routeQuery.data?.directions[0]?.version ?? 3;
  store.captureSavedBaseline(seedVersion);
  store.updateStop("s2", { name: "Two edited" });
}

/** A promise plus the handles a test needs to settle it later. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Mount the real provider with every outside dependency stubbed. */
export function renderWorkspaceHarness(
  options: HarnessOptions = {},
): RenderResult {
  const path = options.path ?? "/routes";
  const workspace = (children?: ReactNode) => (
    <RouteWorkspaceProvider>{children ?? <Probe />}</RouteWorkspaceProvider>
  );
  const routes = (
    <Routes>
      <Route path="/routes" element={workspace(options.children)} />
      <Route path="/routes/:routeId/*" element={workspace(options.children)} />
    </Routes>
  );
  if (options.browser) {
    window.history.replaceState(null, "", path);
    return render(<BrowserRouter>{routes}</BrowserRouter>);
  }
  return render(<MemoryRouter initialEntries={[path]}>{routes}</MemoryRouter>);
}
