import type { z } from "zod";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

export interface OperationRequestSchemas {
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
}

/**
 * One endpoint operation's wire contract (ADR-0038): the request shape it
 * accepts and the success payload it returns, both as shared zod schemas.
 * Responses are parsed at runtime by both sides; request bodies stay with the
 * server's existing validation.
 */
export interface OperationContract<
  TResponse extends z.ZodType = z.ZodType,
  TRequest extends OperationRequestSchemas = OperationRequestSchemas,
> {
  id: string;
  method: HttpMethod;
  path: string;
  request: TRequest;
  response: TResponse;
  successStatus: number;
}

export function defineOperation<
  const TResponse extends z.ZodType,
  const TRequest extends OperationRequestSchemas = OperationRequestSchemas,
>(
  operation: OperationContract<TResponse, TRequest>,
): OperationContract<TResponse, TRequest> {
  return operation;
}

export type OperationResponse<C extends OperationContract> = z.output<
  C["response"]
>;

export type OperationBody<C extends OperationContract> = C["request"] extends {
  body: infer B extends z.ZodType;
}
  ? z.output<B>
  : never;

export type OperationQuery<C extends OperationContract> = C["request"] extends {
  query: infer Q extends z.ZodType;
}
  ? z.output<Q>
  : never;

export type OperationParams<C extends OperationContract> =
  C["request"] extends { params: infer P extends z.ZodType }
    ? z.output<P>
    : never;

export function parseOperationResponse<C extends OperationContract>(
  operation: C,
  data: unknown,
): OperationResponse<C> {
  return operation.response.parse(data) as OperationResponse<C>;
}
