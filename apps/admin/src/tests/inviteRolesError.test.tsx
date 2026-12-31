// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  refetch: vi.fn(),
  mutateAsync: vi.fn(),
}));

vi.mock("@/features/accounts/queries", () => ({
  useRolesQuery: () => ({
    data: [],
    isLoading: false,
    isError: true,
    refetch: mocks.refetch,
  }),
  useInviteAccount: () => ({
    isPending: false,
    mutateAsync: mocks.mutateAsync,
  }),
}));

import { InviteAccountDialog } from "@/features/accounts/InviteAccountDialog";

const owner = {
  userId: "owner-1",
  isSuperAdmin: true,
  role: {
    roleId: "administrator",
    name: "Administrator",
    position: 100,
    permissions: [],
  },
  permissions: [],
};

afterEach(() => cleanup());

describe("Invite dialog when the Role catalogue fails (RA-27)", () => {
  it("shows the failure with a retry instead of an empty picker", () => {
    render(
      <InviteAccountDialog
        open
        onOpenChange={() => {}}
        actor={owner as never}
      />,
    );

    expect(screen.getByText(/could not load roles/i)).toBeTruthy();
    const select = screen.getByLabelText(/role/i);
    expect(select.hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });
});
