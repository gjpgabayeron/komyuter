import {
  parseOperationResponse,
  type OperationBody,
  type OperationContract,
  type OperationParams,
  type OperationQuery,
  type OperationResponse,
} from "@komyuter/shared/contracts";

import { api } from "@/lib/api";

interface OperationInput<C extends OperationContract> {
  params?: OperationParams<C>;
  query?: OperationQuery<C>;
  body?: OperationBody<C>;
}

function buildUrl<C extends OperationContract>(
  operation: C,
  params: OperationParams<C> | undefined,
): string {
  return operation.path.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => {
    const value = (params as Record<string, unknown> | undefined)?.[name];
    if (value === undefined) {
      throw new Error(
        `Missing path parameter "${name}" for ${operation.method} ${operation.path}`,
      );
    }
    return encodeURIComponent(String(value));
  });
}

/**
 * Sends one operation contract request and strict-parses its success payload
 * with the contract's response schema (ADR-0038). The envelope was already
 * unwrapped by the api interceptor; every environment parses.
 */
export async function requestOperation<C extends OperationContract>(
  operation: C,
  input: OperationInput<C> = {},
): Promise<OperationResponse<C>> {
  const response = await api.request<unknown>({
    method: operation.method,
    url: buildUrl(operation, input.params),
    params: input.query,
    data: input.body,
  });
  return parseOperationResponse(operation, response.data);
}
