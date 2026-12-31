// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

import { RouteDeleteDialog } from "@/features/routes/RouteDeleteDialog";

function Host({
  onConfirm,
  onClose,
}: {
  onConfirm: () => Promise<boolean>;
  onClose: () => void;
}) {
  return (
    <RouteDeleteDialog
      open
      routeName="Mandurriao Loop"
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}

const deleteButton = () =>
  screen.getByRole("button", { name: /^delete$/i }) as HTMLButtonElement;

afterEach(cleanup);

describe("the route delete plate (L-5)", () => {
  it("stays open until the server confirms the delete", async () => {
    let settle: (value: boolean) => void = () => {};
    const onConfirm = vi.fn(
      () => new Promise<boolean>((resolve) => (settle = resolve)),
    );
    const onClose = vi.fn();
    render(<Host onConfirm={onConfirm} onClose={onClose} />);

    fireEvent.click(deleteButton());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // The plate is still there, and the action cannot fire twice.
    expect(screen.queryByText(/delete route\?/i)).not.toBeNull();
    expect(
      (screen.getByRole("button", { name: /deleting/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      settle(true);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the plate open when the delete is refused", async () => {
    const onConfirm = vi.fn(async () => false);
    const onClose = vi.fn();
    render(<Host onConfirm={onConfirm} onClose={onClose} />);

    fireEvent.click(deleteButton());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    await act(async () => {});

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText(/delete route\?/i)).not.toBeNull();
    expect(deleteButton().disabled).toBe(false);
  });
});
