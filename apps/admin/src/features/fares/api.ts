import {
  createFareConfigOperation,
  deactivateFareConfigOperation,
  listFareConfigsOperation,
  updateFareConfigOperation,
  type OperationBody,
  type OperationResponse,
} from "@komyuter/shared/contracts";
import { requestOperation } from "@/lib/contracts";

export type CreateFareConfigPayload = OperationBody<
  typeof createFareConfigOperation
>;
export type UpdateFareConfigPayload = OperationBody<
  typeof updateFareConfigOperation
>;

/** List-item shape returned by `GET /api/admin/fare-configs`. */
export type FareConfigListItem = OperationResponse<
  typeof listFareConfigsOperation
>[number];

/** Detail shape returned by create/update endpoints (no reference count). */
export type FareConfigDetail = OperationResponse<
  typeof createFareConfigOperation
>;

export type DeactivateFareConfigResult = OperationResponse<
  typeof deactivateFareConfigOperation
>;

export async function listFareConfigs(): Promise<FareConfigListItem[]> {
  return requestOperation(listFareConfigsOperation);
}

export async function createFareConfig(
  payload: CreateFareConfigPayload,
): Promise<FareConfigDetail> {
  return requestOperation(createFareConfigOperation, { body: payload });
}

export async function updateFareConfig(
  fareConfigId: string,
  patch: UpdateFareConfigPayload,
): Promise<FareConfigDetail> {
  return requestOperation(updateFareConfigOperation, {
    params: { fareConfigId },
    body: patch,
  });
}

export async function deactivateFareConfig(
  fareConfigId: string,
): Promise<DeactivateFareConfigResult> {
  return requestOperation(deactivateFareConfigOperation, {
    params: { fareConfigId },
  });
}
