import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cameraPriority,
  resetCameraQueue,
  scheduleCameraMove,
} from "@/lib/cameraQueue";

afterEach(() => {
  resetCameraQueue();
});

/** Lets the queue's microtask flush run. */
async function flushCameraQueue() {
  await Promise.resolve();
}

describe("camera queue (P4)", () => {
  it("applies only the highest-priority move requested in one commit", async () => {
    const applied: string[] = [];
    scheduleCameraMove("padding", () => applied.push("padding"));
    scheduleCameraMove("routeFit", () => applied.push("routeFit"));
    scheduleCameraMove("poiFocus", () => applied.push("poiFocus"));

    await flushCameraQueue();

    expect(applied).toEqual(["poiFocus"]);
  });

  it("lets an explicit selection outrank a focus queued before it", async () => {
    const applied: string[] = [];
    scheduleCameraMove("poiFocus", () => applied.push("poiFocus"));
    scheduleCameraMove("selection", () => applied.push("selection"));

    await flushCameraQueue();

    expect(applied).toEqual(["selection"]);
  });

  it("keeps a higher-priority request that was queued first", async () => {
    const applied: string[] = [];
    scheduleCameraMove("selection", () => applied.push("selection"));
    scheduleCameraMove("routeFit", () => applied.push("routeFit"));

    await flushCameraQueue();

    expect(applied).toEqual(["selection"]);
  });

  it("replaces an equal-priority request instead of stacking it", async () => {
    const applied: string[] = [];
    scheduleCameraMove("routeFit", () => applied.push("first fit"));
    scheduleCameraMove("routeFit", () => applied.push("second fit"));

    await flushCameraQueue();

    expect(applied).toEqual(["second fit"]);
  });

  it("flushes again for a later commit", async () => {
    const apply = vi.fn();
    scheduleCameraMove("padding", apply);
    await flushCameraQueue();
    scheduleCameraMove("padding", apply);
    await flushCameraQueue();

    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("orders padding below a fit", () => {
    expect(cameraPriority("padding")).toBeLessThan(cameraPriority("routeFit"));
    expect(cameraPriority("routeFit")).toBeLessThan(cameraPriority("poiFocus"));
    expect(cameraPriority("poiFocus")).toBeLessThan(
      cameraPriority("selection"),
    );
  });
});
