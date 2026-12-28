import type { CalendarFinding } from "@marscal/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanReviewPreferences,
  clearHiddenSuggestions,
  findingKey,
  loadHiddenSuggestions,
  rememberHiddenSuggestion,
} from "./review-preferences";

const storageKey = "marscal.calendarReview.hidden";
const calendar: CalendarFinding = { rule: "unused", calendarIds: ["work"], use: "ignore" };
const conflict = (title: string): CalendarFinding => ({
  rule: "different_times",
  calendarIds: ["work", "shared"],
  title,
  copies: [
    { calendarId: "work", start: 1870000000000, allDay: false },
    { calendarId: "shared", start: 1870003600000, allDay: false },
  ],
});

describe("hidden calendar suggestions", () => {
  const data = new Map<string, string>();
  beforeEach(() => {
    data.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps time conflicts distinct on the page and forgets them on reload", () => {
    expect(findingKey(conflict("Planning"))).not.toBe(findingKey(conflict("Demo")));
    rememberHiddenSuggestion(conflict("Planning"));
    expect(data.has(storageKey)).toBe(false);
    rememberHiddenSuggestion(calendar);
    expect(loadHiddenSuggestions()).toEqual([findingKey(calendar)]);
    clearHiddenSuggestions();
    expect(data.has(storageKey)).toBe(false);
  });

  it("leaves a preference saved in another tab alone when hiding a time conflict", () => {
    expect(loadHiddenSuggestions()).toEqual([]);
    const saved = JSON.stringify([findingKey(calendar)]);
    data.set(storageKey, saved);
    rememberHiddenSuggestion(conflict("Planning"));
    expect(data.get(storageKey)).toBe(saved);
  });

  it("removes old event titles and times at startup while keeping calendar preferences", () => {
    const old = JSON.stringify(["different_times", ["a", "b"], ["Private meeting", 100, 200]]);
    const keep = JSON.stringify(["same_calendar", ["c"], null]);
    data.set(storageKey, JSON.stringify([old, keep, "broken", null]));
    data.set("marscal.theme", "dark");
    cleanReviewPreferences();
    cleanReviewPreferences();
    expect(data.get(storageKey)).toBe(JSON.stringify([keep]));
    expect(loadHiddenSuggestions()).toEqual([keep]);
    expect(data.get("marscal.theme")).toBe("dark");
  });

  it("clears event-only or unreadable preferences and ignores stale entries from older tabs", () => {
    for (const raw of [JSON.stringify([findingKey(conflict("Demo"))]), "broken"]) {
      data.set(storageKey, raw);
      expect(loadHiddenSuggestions()).toEqual([]);
      cleanReviewPreferences();
      expect(data.has(storageKey)).toBe(false);
    }
  });

  it("works when the browser blocks storage", () => {
    vi.stubGlobal("localStorage", undefined);
    cleanReviewPreferences();
    rememberHiddenSuggestion(calendar);
    clearHiddenSuggestions();
    expect(loadHiddenSuggestions()).toEqual([]);
  });
});
