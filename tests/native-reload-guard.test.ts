import { afterEach, expect, test } from "bun:test";
import { setReloadGuardSource } from "../web/src/lib/native.ts";

const globals = globalThis as unknown as { window?: unknown };
const originalWindow = globals.window;

afterEach(() => {
  globals.window = originalWindow;
});

test("a failed reload-guard report is retried until the shell accepts it", async () => {
  const calls: Array<Record<string, unknown>> = [];
  let fail = true;
  globals.window = {
    location: { protocol: "tauri:", hostname: "tauri.localhost" },
    __TAURI_INTERNALS__: {
      invoke: async (command: string, args?: Record<string, unknown>) => {
        if (command !== "set_reload_guard") return null;
        if (fail) {
          fail = false;
          throw new Error("ipc failed");
        }
        calls.push(args ?? {});
        return null;
      },
    },
  };

  try {
    setReloadGuardSource("test", true);
    await Bun.sleep(700);
    expect(calls).toEqual([{ busy: true }]);

    setReloadGuardSource("test", false);
    await Bun.sleep(50);
    expect(calls).toEqual([{ busy: true }, { busy: false }]);
  } finally {
    setReloadGuardSource("test", false);
  }
});
