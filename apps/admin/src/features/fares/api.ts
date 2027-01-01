import type { z } from "zod";
import {
  createFareConfigSchema,
  updateFareConfigSchema,
} from "@komyuter/shared";
import type {
  FareConfigDeleteResult,
  FareConfigListItem,
  FareConfiguration,
} from "@komyuter/shared";
import { api } from "@/lib/api";

export type CreateFareConfigPayload = z.infer<typeof createFareConfigSchema>;
export type UpdateFareConfigPayload = z.infer<typeof updateFareConfigSchema>;

/** List-item shape returned by `GET /api/admin/fare-configs`. */
export type { FareConfigListItem };

/** Detail shape returned by create/update endpoints (no reference count). */
export type FareConfigDetail = FareConfiguration;

export type DeactivateFareConfigResult = FareConfigDeleteResult;

export async function listFareConfigs(): Promise<FareConfigListItem[]> {
  const { data } = await api.get<FareConfigListItem[]>(
    "/api/admin/fare-configs",
  );
  return data;
}

export async function createFareConfig(
  payload: CreateFareConfigPayload,
): Promise<FareConfigDetail> {
  const { data } = await api.post<FareConfigDetail>(
    "/api/admin/fare-configs",
    payload,
  );
  return data;
}

export async function updateFareConfig(
  fareConfigId: string,
  patch: UpdateFareConfigPayload,
): Promise<FareConfigDetail> {
  const { data } = await api.put<FareConfigDetail>(
    `/api/admin/fare-configs/${fareConfigId}`,
    patch,
  );
  return data;
}

export async function deactivateFareConfig(
  fareConfigId: string,
): Promise<FareConfigDeleteResult> {
  const { data } = await api.delete<FareConfigDeleteResult>(
    `/api/admin/fare-configs/${fareConfigId}`,
  );
  return data;
}
