// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Permission } from "@komyuter/shared";
import type { RoleActor } from "@/features/accounts/roles";
import type { AccountSummary } from "@komyuter/shared";

const mocks = vi.hoisted(() => ({
  roles: [] as unknown[],
  invite: { isPending: false, mutateAsync: vi.fn() },
  reset: { isPending: false, mutateAsync: vi.fn() },
  status: { isPending: false, mutateAsync: vi.fn() },
  toast: { error: vi.fn() },
  noop: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/features/accounts/queries", () => ({
  useRolesQuery: () => ({
    data: mocks.roles,
    isLoading: false,
    isError: false,
  }),
  useInviteAccount: () => mocks.invite,
  useResetAccountPassword: () => mocks.reset,
  useSetAccountStatus: () => mocks.status,
}));

import { InviteAccountDialog } from "@/features/accounts/InviteAccountDialog";
import { ResetPasswordDialog } from "@/features/accounts/ResetPasswordDialog";
import { AccountStatusDialog } from "@/features/accounts/AccountStatusDialog";

const ADMINISTRATOR_ROLE = {
  roleId: "administrator",
  name: "Administrator",
  position: 100,
  permissions: [] as Permission[],
};

const owner: RoleActor = {
  userId: "owner-1",
  isSuperAdmin: true,
  role: ADMINISTRATOR_ROLE,
  permissions: ADMINISTRATOR_ROLE.permissions,
};

const target: AccountSummary = {
  userId: "account-1",
  email: "plotter@komyuter.ph",
  name: "Plotter",
  role: ADMINISTRATOR_ROLE,
  isSuperAdmin: false,
  isActive: true,
  mustChangePassword: false,
  lastSignInAt: null,
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const escape = () =>
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });

beforeEach(() => {
  mocks.roles = [ADMINISTRATOR_ROLE];
  mocks.invite = { isPending: false, mutateAsync: vi.fn() };
  mocks.reset = { isPending: false, mutateAsync: vi.fn() };
  mocks.status = { isPending: false, mutateAsync: vi.fn() };
  mocks.toast.error.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("InviteAccountDialog", () => {
  it("requires an explicit Role instead of defaulting to one (A8)", () => {
    const onOpenChange = vi.fn();
    render(
      <InviteAccountDialog open onOpenChange={onOpenChange} actor={owner} />,
    );

    const select = screen.getByLabelText(/role/i) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(screen.getByRole("option", { name: "Select a Role" })).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Invite" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("cannot be dismissed while the invitation is pending (A1)", async () => {
    const onOpenChange = vi.fn();
    const pending = deferred<unknown>();
    mocks.invite = {
      isPending: false,
      mutateAsync: vi.fn(() => pending.promise),
    };

    const { rerender } = render(
      <InviteAccountDialog open onOpenChange={onOpenChange} actor={owner} />,
    );

    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "plotter@komyuter.ph" },
    });
    fireEvent.change(screen.getByLabelText(/role/i), {
      target: { value: "administrator" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));

    mocks.invite.isPending = true;
    // The dialog re-renders with the pending flag before Escape is pressed.
    rerender(
      <InviteAccountDialog open onOpenChange={onOpenChange} actor={owner} />,
    );
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );

    escape();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText("Invite Account")).toBeTruthy();

    pending.resolve({ account: target, temporaryPassword: "temp-pass-1" });
    await waitFor(() =>
      expect(screen.getAllByText("Temporary Password").length).toBeGreaterThan(
        0,
      ),
    );
  });
});

describe("ResetPasswordDialog", () => {
  it("keeps a pending reset open and shows the password for its own Account (A1)", async () => {
    const onOpenChange = vi.fn();
    const pending = deferred<unknown>();
    mocks.reset = {
      isPending: false,
      mutateAsync: vi.fn(() => pending.promise),
    };

    const { rerender } = render(
      <ResetPasswordDialog account={target} onOpenChange={onOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    mocks.reset.isPending = true;
    rerender(
      <ResetPasswordDialog account={target} onOpenChange={onOpenChange} />,
    );

    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );

    escape();
    expect(onOpenChange).not.toHaveBeenCalled();

    pending.resolve({
      account: target,
      temporaryPassword: "temp-pass-2",
    });
    await waitFor(() =>
      expect(screen.getAllByText("Temporary Password").length).toBeGreaterThan(
        0,
      ),
    );
    expect(screen.getAllByText(/plotter@komyuter\.ph/).length).toBeGreaterThan(
      0,
    );
  });

  it("never renders a late password for a different Account (A1)", async () => {
    const onOpenChange = vi.fn();
    const pending = deferred<unknown>();
    mocks.reset = {
      isPending: false,
      mutateAsync: vi.fn(() => pending.promise),
    };

    const { rerender } = render(
      <ResetPasswordDialog account={target} onOpenChange={onOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    mocks.reset.isPending = true;

    const other: AccountSummary = {
      ...target,
      userId: "account-2",
      email: "other@komyuter.ph",
    };
    rerender(
      <ResetPasswordDialog account={other} onOpenChange={onOpenChange} />,
    );

    await act(async () => {
      pending.resolve({ account: target, temporaryPassword: "temp-pass-3" });
      await pending.promise;
      await Promise.resolve();
    });
    expect(screen.queryByText("temp-pass-3")).toBeNull();
  });
});

describe("Issued Temporary Password is acknowledgement-only (RA-08)", () => {
  it("refuses Escape after the password is shown and closes only on Done", async () => {
    const onOpenChange = vi.fn();
    mocks.invite = {
      isPending: false,
      mutateAsync: vi.fn(async () => ({
        account: target,
        temporaryPassword: "temp-pass-9",
      })),
    };
    render(
      <InviteAccountDialog open onOpenChange={onOpenChange} actor={owner} />,
    );

    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "new@komyuter.ph" },
    });
    fireEvent.change(screen.getByLabelText(/role/i), {
      target: { value: "administrator" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));

    const field = (await vi.waitFor(() =>
      screen.getByDisplayValue("temp-pass-9"),
    )) as HTMLInputElement;
    expect(field.value).toBe("temp-pass-9");
    escape();

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("temp-pass-9")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /done/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("AccountStatusDialog against a changed row (M-15)", () => {
  const active: AccountSummary = { ...target, isActive: true };

  it("refuses the confirm when the row flipped while the dialog sat open", () => {
    const onOpenChange = vi.fn();
    render(
      <AccountStatusDialog
        account={active}
        current={{ ...active, isActive: false }}
        action="deactivate"
        actor={owner}
        onOpenChange={onOpenChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));

    expect(mocks.status.mutateAsync).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("writes the reviewed action while the live row still offers it", async () => {
    const onOpenChange = vi.fn();
    mocks.status.mutateAsync.mockResolvedValue({
      ...active,
      isActive: false,
    });
    render(
      <AccountStatusDialog
        account={active}
        current={active}
        action="deactivate"
        actor={owner}
        onOpenChange={onOpenChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));

    await waitFor(() =>
      expect(mocks.status.mutateAsync).toHaveBeenCalledWith({
        userId: active.userId,
        isActive: false,
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
