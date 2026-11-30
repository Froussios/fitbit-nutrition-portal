// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { fillInfoNote, infoTip } from "../src/ui/info-tip";

describe("infoTip", () => {
  it("is an (i) button naming what it explains, with the explanation in a popover it opens", () => {
    document.body.replaceChildren(infoTip("About the diary", "First point.", false, "Second point."));
    const button = document.querySelector<HTMLButtonElement>("button.info")!;
    expect(button.getAttribute("aria-label")).toBe("About the diary");
    const note = document.getElementById(button.getAttribute("popovertarget")!)!;
    expect(note.getAttribute("popover")).toBe("auto");
    // Several points are a list, quick to scan; a point given as false is left out.
    expect([...note.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["First point.", "Second point."]);
  });

  it("shows a single point as a line, not a one-item list", () => {
    document.body.replaceChildren(infoTip("About", "Only point.", undefined));
    const note = document.querySelector(".info-note")!;
    expect(note.querySelector("ul")).toBeNull();
    expect(note.querySelector("p")!.textContent).toBe("Only point.");
  });

  it("gives each popover an ID of its own", () => {
    document.body.replaceChildren(infoTip("One", "a"), infoTip("Two", "b"));
    const [a, b] = [...document.querySelectorAll("button.info")].map((x) => x.getAttribute("popovertarget"));
    expect(a).not.toBe(b);
  });

  it("can be refilled, as the editor does when it opens a saved one", () => {
    document.body.replaceChildren(infoTip("About", "A.", "B."));
    const note = document.querySelector<HTMLElement>(".info-note")!;
    fillInfoNote(note, ["Now.", "A.", "B."]);
    expect([...note.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Now.", "A.", "B."]);
  });
});
