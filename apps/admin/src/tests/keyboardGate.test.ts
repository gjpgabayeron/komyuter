// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { dialogOwnsKeyboard } from "@/lib/keyboardGate";

function mount(role: string): HTMLElement {
  const element = document.createElement("div");
  element.setAttribute("role", role);
  document.body.append(element);
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("Dialog keyboard ownership (L-17)", () => {
  it("lets the editor keep the keyboard when nothing is open", () => {
    expect(dialogOwnsKeyboard(false, document)).toBe(false);
  });

  it("stands down for a provider dialog even before it renders", () => {
    expect(dialogOwnsKeyboard(true, document)).toBe(true);
  });

  it("stands down for a dialog a child rendered", () => {
    mount("alertdialog");
    expect(dialogOwnsKeyboard(false, document)).toBe(true);
  });

  it("stands down for an open menu", () => {
    mount("menu");
    expect(dialogOwnsKeyboard(false, document)).toBe(true);
  });

  it("does not treat ordinary content as a dialog", () => {
    mount("main");
    expect(dialogOwnsKeyboard(false, document)).toBe(false);
  });
});
