import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

/** The phone's pieces of ui/pcfiles.js that need no screen: the hold, where the menu goes, what it offers. */
const ui: any = await import(pathToFileURL(join(__dirname, "..", "ui", "pcfiles.js")).href);

describe("holding a finger on the terminal (a phone)", () => {
  it("fires after half a second with the finger still, at where it was pressed", () => {
    vi.useFakeTimers();
    const fired: number[][] = [];
    const lp = ui.longPress({ onFire: (x: number, y: number) => fired.push([x, y]) });
    lp.down(100, 200);
    vi.advanceTimersByTime(499);
    expect(fired).toEqual([]);
    lp.move(105, 206); // a finger trembles a little
    vi.advanceTimersByTime(1);
    expect(fired).toEqual([[100, 200]]);
    expect(lp.up()).toBe(true); // the lift is kept from being a tap
    vi.useRealTimers();
  });

  it("a drag (scrolling) or a quick tap never fires", () => {
    vi.useFakeTimers();
    const onFire = vi.fn();
    const lp = ui.longPress({ onFire });
    lp.down(10, 10);
    lp.move(10, 22);
    vi.advanceTimersByTime(1000);
    expect(lp.up()).toBe(false);
    lp.down(10, 10);
    vi.advanceTimersByTime(200);
    expect(lp.up()).toBe(false);
    vi.advanceTimersByTime(1000);
    lp.down(10, 10);
    lp.cancel(); // a second finger
    vi.advanceTimersByTime(1000);
    expect(onFire).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("the menu sits above the finger, centred, and always whole on the screen", () => {
    expect(ui.menuPlace(200, 400, 180, 44, 390, 800)).toEqual({ left: 110, top: 342 });
    // Near the top: below the finger. Near the edges: pushed inside.
    expect(ui.menuPlace(200, 30, 180, 44, 390, 800)).toEqual({ left: 110, top: 44 });
    expect(ui.menuPlace(5, 400, 180, 44, 390, 800).left).toBe(8);
    expect(ui.menuPlace(385, 400, 180, 44, 390, 800).left).toBe(202);
    expect(ui.menuPlace(200, 790, 180, 44, 390, 800).top).toBe(732);
  });

  it("offers Copy with a selection, Select all and Copy visible text without; Paste only where one may type", () => {
    expect(ui.termMenuItems({ selection: "ls -la" }).map((i: any) => i.id)).toEqual(["copy", "paste", "text"]);
    expect(ui.termMenuItems({ selection: "" }).map((i: any) => i.id)).toEqual(["selectAll", "copyVisible", "paste", "text"]);
    expect(ui.termMenuItems({ canPaste: false }).find((i: any) => i.id === "paste").disabled).toBe(true);
  });
});
