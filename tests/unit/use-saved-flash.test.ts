import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { savedTimer } from "@/components/use-saved-flash";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("holds Saved for two seconds, then returns to Save", () => {
  const seen: boolean[] = [];
  savedTimer((saved) => seen.push(saved)).flash();
  vi.advanceTimersByTime(1999);
  expect(seen).toEqual([true]);
  vi.advanceTimersByTime(1);
  expect(seen).toEqual([true, false]);
});

it("restarts the two seconds on a second save", () => {
  const seen: boolean[] = [];
  const timer = savedTimer((saved) => seen.push(saved));
  timer.flash();
  vi.advanceTimersByTime(1500);
  timer.flash();
  vi.advanceTimersByTime(1999);
  expect(seen).toEqual([true, true]);
  vi.advanceTimersByTime(1);
  expect(seen).toEqual([true, true, false]);
});

it("cancel stops a pending reset", () => {
  const seen: boolean[] = [];
  const timer = savedTimer((saved) => seen.push(saved));
  timer.flash();
  timer.cancel();
  vi.advanceTimersByTime(5000);
  expect(seen).toEqual([true]);
});
