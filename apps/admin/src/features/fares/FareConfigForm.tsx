import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

import type { FareConfigDetail, FareConfigListItem } from "./api";
import { formatPeso } from "./format";
import { farePreviewRows } from "./preview";
import {
  useCreateFareConfig,
  useFareConfigsQuery,
  useUpdateFareConfig,
} from "./queries";
import {
  validateDefaultRequired,
  validateDefaultUnset,
  validateFareConfigForm,
  type FareConfigFormErrors,
  type FareConfigFormValues,
} from "./validation";

interface FareConfigFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Present in edit mode: the form is prefilled from this row. */
  config?: FareConfigListItem | null;
  /**
   * Whether the "Set as default" switch is offered. It is the form's own
   * mutating control, so it is omitted rather than disabled for an Account
   * without `FARES_EDIT` (`fareAccess().showDefaultToggle`, ticket #48). It
   * defaults to true: every host able to open this dialog may set the default.
   */
  showDefaultToggle?: boolean;
  /**
   * Called with the newly created configuration, before the dialog closes.
   * Lets a host that opened the form mid-task (the route picker, issue #15)
   * select what was just created instead of sending the admin hunting for it.
   */
  onCreated?: (config: FareConfigDetail) => void;
}

/** LTFRB defaults: ₱13 base fare, 4 km base distance, ₱1.80/km, 20% discounts. */
const LTFRB_DEFAULTS: FareConfigFormValues = {
  label: "",
  base_fare: "13",
  base_distance_km: "4",
  rate_per_km: "1.8",
  student_discount_pct: "20",
  senior_discount_pct: "20",
  is_active: true,
  is_default: false,
};

function formValuesFromConfig(
  config: FareConfigListItem,
): FareConfigFormValues {
  return {
    label: config.label,
    base_fare: String(config.base_fare),
    base_distance_km: String(config.base_distance_km),
    rate_per_km: String(config.rate_per_km),
    student_discount_pct: String(config.student_discount_pct),
    senior_discount_pct: String(config.senior_discount_pct),
    is_active: config.is_active,
    is_default: config.is_default,
  };
}

interface NumberFieldProps {
  id: string;
  label: string;
  value: string;
  error?: string;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: string) => void;
}

function NumberField({
  id,
  label,
  value,
  error,
  min,
  max,
  step = 0.01,
  onChange,
}: NumberFieldProps) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error ? (
        <p id={`${id}-error`} className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Create/edit dialog for a fare configuration (US2/US3).
 * Edit mode prefills from the row, edits `is_active` together with the fare
 * values, and submits via `useUpdateFareConfig`; server CONFLICT rejections
 * (inactive-default guard) surface as an error toast with the dialog open and
 * the entered values intact. The default-implies-active invariant (FR-015) is
 * enforced inline by `validateFareConfigForm` for both modes.
 *
 * `onCreated` reports the created row to the host so a caller that opened this
 * form mid-task can select it — see `FareConfigSelect` (issue #15).
 */
export function FareConfigForm({
  open,
  onOpenChange,
  config = null,
  onCreated,
  showDefaultToggle = true,
}: FareConfigFormProps) {
  const [values, setValues] = useState<FareConfigFormValues>(LTFRB_DEFAULTS);
  const [errors, setErrors] = useState<FareConfigFormErrors>({});
  const id = useId();

  const { data: configs } = useFareConfigsQuery();
  const create = useCreateFareConfig();
  const update = useUpdateFareConfig();
  const isSaving = create.isPending || update.isPending;

  // The mutation result object is a fresh observer each render, so the open
  // effect must reach it by ref: listing it as a dependency would re-run the
  // reset on every render and hide a refusal the moment it arrives (RA-29).
  const createRef = useRef(create);
  const updateRef = useRef(update);
  createRef.current = create;
  updateRef.current = update;

  const existingLabels = (configs ?? []).map((config) => ({
    label: config.label,
    fare_config_id: config.fare_config_id,
  }));

  useEffect(() => {
    if (open) {
      setValues(config ? formValuesFromConfig(config) : LTFRB_DEFAULTS);
      setErrors({});
      // RA-29: a refusal from the previous session must not greet the next
      // open, and a stale prefill must not survive either.
      createRef.current.reset();
      updateRef.current.reset();
    }
  }, [open, config]);

  const set = <K extends keyof FareConfigFormValues>(
    key: K,
    value: FareConfigFormValues[K],
  ) => setValues((prev) => ({ ...prev, [key]: value }));

  // Exact LTFRB totals for the values currently typed. `null` while a field is
  // invalid or mid-typing, so the table never shows a fare that could not be
  // saved.
  const preview = farePreviewRows(values);

  const handleOpenChange = (next: boolean) => {
    // F1: a save in flight must not be dismissed; the response (and the
    // server message if it refuses) belongs to this dialog.
    if (!next && isSaving) return;
    if (!next) {
      setValues(LTFRB_DEFAULTS);
      setErrors({});
    }
    onOpenChange(next);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) {
      return;
    }
    const nextErrors = validateFareConfigForm(
      values,
      existingLabels,
      config?.fare_config_id,
    );
    if (config) {
      const defaultUnset = validateDefaultUnset(
        values,
        config.fare_config_id,
        configs ?? [],
      );
      if (defaultUnset) {
        nextErrors.form = defaultUnset;
      }
    } else {
      // L-23: the create half of the same invariant — the first configuration
      // has to be the default, or the dataset ends up with none.
      const defaultRequired = validateDefaultRequired(values, configs ?? []);
      if (defaultRequired) {
        nextErrors.form = defaultRequired;
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }
    const shared = {
      label: values.label.trim(),
      base_fare: Number(values.base_fare),
      base_distance_km: Number(values.base_distance_km),
      rate_per_km: Number(values.rate_per_km),
      student_discount_pct: Number(values.student_discount_pct),
      senior_discount_pct: Number(values.senior_discount_pct),
      is_default: values.is_default,
    };
    try {
      if (config) {
        // M27: send only fields the operator actually changed. Re-sending the
        // open-time snapshot would re-steal the default (or reactivate a config
        // another admin just deactivated) with no version precondition.
        const patch = {
          ...(shared.label !== config.label ? { label: shared.label } : {}),
          ...(shared.base_fare !== Number(config.base_fare)
            ? { base_fare: shared.base_fare }
            : {}),
          ...(shared.base_distance_km !== Number(config.base_distance_km)
            ? { base_distance_km: shared.base_distance_km }
            : {}),
          ...(shared.rate_per_km !== Number(config.rate_per_km)
            ? { rate_per_km: shared.rate_per_km }
            : {}),
          ...(shared.student_discount_pct !==
          Number(config.student_discount_pct)
            ? { student_discount_pct: shared.student_discount_pct }
            : {}),
          ...(shared.senior_discount_pct !== Number(config.senior_discount_pct)
            ? { senior_discount_pct: shared.senior_discount_pct }
            : {}),
          ...(shared.is_default !== config.is_default
            ? { is_default: shared.is_default }
            : {}),
          ...(values.is_active !== config.is_active
            ? { is_active: values.is_active }
            : {}),
        };
        if (Object.keys(patch).length > 0) {
          await update.mutateAsync({
            fareConfigId: config.fare_config_id,
            patch,
          });
        }
      } else {
        const created = await create.mutateAsync(shared);
        onCreated?.(created);
      }
      handleOpenChange(false);
    } catch {
      // The mutation's onError already surfaces the server message (including
      // CONFLICT from the inactive-default guard) as a toast; keep the dialog
      // open with the entered values so the admin can correct and resubmit.
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {config ? "Edit fare configuration" : "New fare configuration"}
            </DialogTitle>
            <DialogDescription>
              Fares follow the LTFRB formula: a base fare plus a per-kilometer
              rate beyond the base distance.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-label`}>Label</Label>
              <Input
                id={`${id}-label`}
                value={values.label}
                onChange={(event) => set("label", event.target.value)}
                placeholder="e.g. Jeepney — city routes"
                aria-invalid={errors.label ? true : undefined}
                aria-describedby={
                  errors.label ? `${id}-label-error` : undefined
                }
              />
              {errors.label ? (
                <p
                  id={`${id}-label-error`}
                  className="text-destructive text-xs"
                >
                  {errors.label}
                </p>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <NumberField
                id={`${id}-base-fare`}
                label="Base fare (₱)"
                value={values.base_fare}
                error={errors.base_fare}
                onChange={(value) => set("base_fare", value)}
              />
              <NumberField
                id={`${id}-base-distance`}
                label="Base distance (km)"
                value={values.base_distance_km}
                error={errors.base_distance_km}
                onChange={(value) => set("base_distance_km", value)}
              />
              <NumberField
                id={`${id}-rate`}
                label="Rate per km (₱)"
                value={values.rate_per_km}
                error={errors.rate_per_km}
                onChange={(value) => set("rate_per_km", value)}
              />
              <NumberField
                id={`${id}-student`}
                label="Student discount (%)"
                value={values.student_discount_pct}
                error={errors.student_discount_pct}
                min={0}
                max={100}
                step={1}
                onChange={(value) => set("student_discount_pct", value)}
              />
              <NumberField
                id={`${id}-senior`}
                label="Senior / PWD discount (%)"
                value={values.senior_discount_pct}
                error={errors.senior_discount_pct}
                min={0}
                max={100}
                step={1}
                onChange={(value) => set("senior_discount_pct", value)}
              />
            </div>

            {preview ? (
              <div className="rounded-md border p-3">
                <p className="text-xs font-medium">Sample fares</p>
                <p className="text-muted-foreground mt-0.5 text-[11px]">
                  Exact totals from this configuration, before saving.
                </p>
                <table className="mt-2 w-full text-xs tabular-nums">
                  <thead>
                    <tr className="text-muted-foreground text-left">
                      <th className="font-medium">Distance</th>
                      <th className="text-right font-medium">Regular</th>
                      <th className="text-right font-medium">Student</th>
                      <th className="text-right font-medium">Senior / PWD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((row) => (
                      <tr key={row.distanceKm} className="border-t">
                        <td className="py-1">{row.distanceKm} km</td>
                        <td className="py-1 text-right">
                          {formatPeso(row.regular)}
                        </td>
                        <td className="py-1 text-right">
                          {formatPeso(row.student)}
                        </td>
                        <td className="py-1 text-right">
                          {formatPeso(row.senior)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {config ? (
              <div className="flex items-center justify-between gap-4 rounded-md border p-3">
                <div className="grid gap-0.5">
                  <Label htmlFor={`${id}-active`}>Active</Label>
                  <p
                    id={`${id}-active-hint`}
                    className="text-muted-foreground text-xs"
                  >
                    Inactive configurations are not offered for new routes.
                  </p>
                </div>
                <Switch
                  id={`${id}-active`}
                  checked={values.is_active}
                  onCheckedChange={(checked) => set("is_active", checked)}
                  aria-describedby={`${id}-active-hint`}
                />
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-4 rounded-md border p-3">
              <div className="grid gap-0.5">
                <Label htmlFor={`${id}-default`}>Set as default</Label>
                <p
                  id={`${id}-default-hint`}
                  className="text-muted-foreground text-xs"
                >
                  Routes without an assigned configuration use the default.
                </p>
              </div>
              {showDefaultToggle ? (
                <Switch
                  id={`${id}-default`}
                  checked={values.is_default}
                  onCheckedChange={(checked) => set("is_default", checked)}
                  aria-describedby={`${id}-default-hint`}
                />
              ) : null}
            </div>
          </div>

          {errors.form ? (
            <p role="alert" className="text-destructive text-xs">
              {errors.form}
            </p>
          ) : null}

          {create.error !== null || update.error !== null ? (
            <p role="alert" className="text-destructive text-xs">
              {(create.error ?? update.error)?.message}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isSaving}
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving}>
              {isSaving
                ? "Saving…"
                : config
                  ? "Save changes"
                  : "Save configuration"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
