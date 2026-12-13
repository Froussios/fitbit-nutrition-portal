// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createEntryCard } from "../src/ui/entry-card";

describe("createEntryCard", () => {
  it("names the tab shown on the card, which takes that tab's colour", () => {
    const card = createEntryCard(document.createElement("div"), document.createElement("div"), document.createElement("div"), document.createElement("div"));
    expect(card.element.dataset.tab).toBe("log");
    card.setPrep(true, 0);
    card.setMeals(true);
    card.show("prep");
    expect(card.element.dataset.tab).toBe("prep");
    card.show("meals");
    expect(card.element.dataset.tab).toBe("meals");
  });

  it("counts the notes waiting on their tab, and names the count", () => {
    const card = createEntryCard(document.createElement("div"), document.createElement("div"), document.createElement("div"), document.createElement("div"));
    const tab = card.element.querySelector<HTMLElement>("#tab-notes")!;
    expect(tab.hidden).toBe(true);
    card.setNotes(true, 3);
    expect(tab.hidden).toBe(false);
    expect(tab.querySelector(".count.waiting")?.textContent).toBe("3");
    expect(tab.getAttribute("aria-label")).toBe("Notes, 3 waiting");
    card.setNotes(true, 0);
    expect(tab.querySelector(".count")).toBeNull();
    expect(tab.getAttribute("aria-label")).toBe("Notes");
  });

  it("shows no count on the Saved meals tab", () => {
    const card = createEntryCard(document.createElement("div"), document.createElement("div"), document.createElement("div"), document.createElement("div"));
    card.setPrep(true, 0);
    card.setMeals(true);
    const tab = card.element.querySelector<HTMLElement>("#tab-meals")!;
    expect(tab.textContent).toContain("Saved meals");
    expect(tab.querySelector(".count")).toBeNull();
  });

  it("falls back to the log form's colour when the tab shown is not available", () => {
    const card = createEntryCard(document.createElement("div"), document.createElement("div"), document.createElement("div"), document.createElement("div"));
    card.show("prep");
    expect(card.element.dataset.tab).toBe("log");
  });
});
