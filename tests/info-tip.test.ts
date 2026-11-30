// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { infoTip } from "../src/ui/info-tip";

describe("infoTip", () => {
  it("is an (i) button naming what it explains, with the explanation in a popover it opens", () => {
    document.body.replaceChildren(infoTip("About the diary", "First part. ", false, "Second part."));
    const button = document.querySelector<HTMLButtonElement>("button.info")!;
    expect(button.getAttribute("aria-label")).toBe("About the diary");
    const note = document.getElementById(button.getAttribute("popovertarget")!)!;
    expect(note.getAttribute("popover")).toBe("auto");
    expect(note.textContent).toBe("First part. Second part.");
  });

  it("gives each popover an ID of its own", () => {
    document.body.replaceChildren(infoTip("One", "a"), infoTip("Two", "b"));
    const [a, b] = [...document.querySelectorAll("button.info")].map((x) => x.getAttribute("popovertarget"));
    expect(a).not.toBe(b);
  });
});
