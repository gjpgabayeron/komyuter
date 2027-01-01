import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AxiosRequestConfig, AxiosResponse } from "axios";
import { z } from "zod";
import {
  defineOperation,
  deleteRouteOperation,
} from "@komyuter/shared/contracts";
import { api, AUTH_TOKEN_KEY } from "@/lib/api";
import { requestOperation } from "@/lib/contracts";

/** The client never touches `window`, but the axios interceptors read storage. */
function installLocalStorage(): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  globalThis.localStorage = storage;
}

const originalAdapter = api.defaults.adapter;

function respondWith(body: unknown, status = 200): AxiosRequestConfig[] {
  const calls: AxiosRequestConfig[] = [];
  api.defaults.adapter = async (config) => {
    calls.push(config);
    const response: AxiosResponse = {
      data: body,
      status,
      statusText: String(status),
      headers: {},
      config: config as never,
    };
    return response;
  };
  return calls;
}

function sentBody(data: unknown): unknown {
  return typeof data === "string" ? JSON.parse(data) : data;
}

describe("requestOperation", () => {
  beforeEach(() => {
    installLocalStorage();
    localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  });

  afterEach(() => {
    api.defaults.adapter = originalAdapter;
    localStorage.clear();
  });

  it("builds the URL from path params, forwards query and strict-parses the response", async () => {
    const calls = respondWith({
      success: true,
      data: { route_id: "route-1" },
    });

    const result = await requestOperation(deleteRouteOperation, {
      params: { routeId: "route/1" },
      query: { base_version: 2 },
    });

    expect(result).toEqual({ route_id: "route-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("delete");
    expect(calls[0].url).toBe("/api/admin/routes/route%2F1");
    expect(calls[0].params).toEqual({ base_version: 2 });
    expect(calls[0].data).toBeUndefined();
  });

  it("sends the request body through axios and returns the parsed response", async () => {
    const operation = defineOperation({
      id: "testWrite",
      method: "POST",
      path: "/api/admin/test/:id",
      request: {
        params: z.object({ id: z.string().min(1) }),
        body: z.object({ name: z.string().min(1) }),
      },
      response: z.object({ id: z.string(), name: z.string() }),
      successStatus: 201,
    });
    const calls = respondWith(
      { success: true, data: { id: "x", name: "ok" } },
      201,
    );

    const result = await requestOperation(operation, {
      params: { id: "x" },
      body: { name: "ok" },
    });

    expect(result).toEqual({ id: "x", name: "ok" });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("post");
    expect(calls[0].url).toBe("/api/admin/test/x");
    expect(sentBody(calls[0].data)).toEqual({ name: "ok" });
  });

  it("rejects a response that does not match the operation contract", async () => {
    respondWith({ success: true, data: {} });

    await expect(
      requestOperation(deleteRouteOperation, {
        params: { routeId: "route-1" },
        query: { base_version: 1 },
      }),
    ).rejects.toThrow();
  });

  it("refuses to send when a path parameter is missing", async () => {
    const calls = respondWith({ success: true, data: { route_id: "route-1" } });

    await expect(
      requestOperation(deleteRouteOperation, {
        params: {} as never,
        query: { base_version: 1 },
      }),
    ).rejects.toThrow(
      'Missing path parameter "routeId" for DELETE /api/admin/routes/:routeId',
    );
    expect(calls).toHaveLength(0);
  });
});
