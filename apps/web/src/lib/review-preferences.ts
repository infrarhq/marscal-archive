import type { CalendarFinding } from "@marscal/core";

const HIDDEN_KEY = "marscal.calendarReview.hidden";

/** Event details distinguish two time conflicts on the same calendars within one page. */
export function findingKey(f: CalendarFinding) {
  return JSON.stringify([
    f.rule,
    [...f.calendarIds].sort(),
    f.rule === "different_times" ? [f.title, ...f.copies.map((c) => c.start)] : null,
  ]);
}

/** Only keys made from the rule and calendar IDs can outlive the review. */
function calendarOnly(key: unknown): key is string {
  if (typeof key !== "string") return false;
  try {
    const parts: unknown = JSON.parse(key);
    return (
      Array.isArray(parts) &&
      parts.length === 3 &&
      typeof parts[0] === "string" &&
      parts[0] !== "different_times" &&
      Array.isArray(parts[1]) &&
      parts[1].every((id: unknown) => typeof id === "string") &&
      parts[2] === null
    );
  } catch {
    return false;
  }
}

function decode(raw: string): string[] {
  try {
    const keys: unknown = JSON.parse(raw);
    return Array.isArray(keys) ? keys.filter(calendarOnly) : [];
  } catch {
    return [];
  }
}

/** Remove old event details at startup, even if the person never opens Calendar review again. */
export function cleanReviewPreferences() {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY);
    if (raw === null) return;
    const keys = decode(raw);
    if (keys.length && raw === JSON.stringify(keys)) return;
    localStorage.removeItem(HIDDEN_KEY);
    if (keys.length) localStorage.setItem(HIDDEN_KEY, JSON.stringify(keys));
  } catch {
    // Storage can be unavailable in private windows and embedded pages.
  }
}

export function loadHiddenSuggestions(): string[] {
  try {
    return decode(localStorage.getItem(HIDDEN_KEY) ?? "[]");
  } catch {
    return [];
  }
}

export function rememberHiddenSuggestion(f: CalendarFinding) {
  if (f.rule === "different_times") return;
  const keys = new Set(loadHiddenSuggestions());
  keys.add(findingKey(f));
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...keys]));
  } catch {
    // The page can still hide suggestions in memory.
  }
}

export function clearHiddenSuggestions() {
  try {
    localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // The page can still show suggestions again.
  }
}
