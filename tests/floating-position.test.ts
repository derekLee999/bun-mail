import { describe, expect, test } from "bun:test";
import { placeFloatingBox } from "../web/src/lib/floating-position.ts";

const viewport = { width: 800, height: 600 };

describe("placing the selection pill", () => {
  test("sits above the caret when there is room", () => {
    expect(
      placeFloatingBox(
        { left: 300, right: 340, top: 400, bottom: 420 },
        { width: 200, height: 40 },
        viewport,
      ),
    ).toEqual({ left: 220, top: 350, placement: "above" });
  });

  test("flips below when the caret is near the top", () => {
    expect(
      placeFloatingBox(
        { left: 300, right: 340, top: 20, bottom: 40 },
        { width: 200, height: 40 },
        viewport,
      ),
    ).toEqual({ left: 220, top: 50, placement: "below" });
  });

  test("stops at the right edge instead of being cut off", () => {
    expect(
      placeFloatingBox(
        { left: 780, right: 800, top: 300, bottom: 320 },
        { width: 200, height: 40 },
        viewport,
      ).left,
    ).toBe(590);
  });

  test("a tall card still starts inside the window", () => {
    expect(
      placeFloatingBox(
        { left: 300, right: 340, top: 400, bottom: 420 },
        { width: 400, height: 580 },
        viewport,
      ).top,
    ).toBe(10);
  });
});

import { placeInsightPanel, INSIGHT_MAX_HEIGHT } from "../web/src/lib/floating-position.ts";

describe("placing the floating card", () => {
  test("opens on the side with room and stays there as the answer grows", () => {
    const anchor = { left: 300, right: 340, top: 420, bottom: 437 };
    const loading = placeInsightPanel(
      anchor,
      { width: 412, height: 208 },
      { width: 800, height: 900 },
    );
    const answered = placeInsightPanel(
      anchor,
      { width: 412, height: 434 },
      { width: 800, height: 900 },
    );

    expect(loading.placement).toBe("below");
    expect(answered.placement).toBe("below");
    expect(answered.top).toBe(loading.top);
    expect(loading.top).toBe(449);
  });

  test("a lower selection opens the card above it", () => {
    const position = placeInsightPanel(
      { left: 300, right: 340, top: 840, bottom: 860 },
      { width: 412, height: 300 },
      { width: 800, height: 900 },
    );
    expect(position.placement).toBe("above");
    expect(position.top).toBe(528);
    expect(position.maxHeight).toBe(INSIGHT_MAX_HEIGHT);
  });

  test("a long answer scrolls instead of crossing the selection", () => {
    const position = placeInsightPanel(
      { left: 300, right: 340, top: 420, bottom: 437 },
      { width: 412, height: 800 },
      { width: 800, height: 900 },
    );
    expect(position.maxHeight).toBe(439);
    expect(position.maxHeight).toBeLessThan(800);
  });

  test("the card height cap applies on tall windows", () => {
    const position = placeInsightPanel(
      { left: 300, right: 340, top: 1200, bottom: 1220 },
      { width: 412, height: 300 },
      { width: 1200, height: 2000 },
    );
    expect(position.placement).toBe("above");
    expect(position.maxHeight).toBe(INSIGHT_MAX_HEIGHT);
  });
});
