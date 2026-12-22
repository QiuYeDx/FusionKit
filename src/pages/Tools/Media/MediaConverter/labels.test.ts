import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("tells a developer on a Mac to build ffmpeg, and everyone else to reinstall", async () => {
  const advice = async (platform: string) => {
    vi.resetModules();
    vi.stubGlobal("window", { mediaConverter: { platform } });
    return (await import("./labels")).ENGINE_ADVICE_LABELS;
  };
  expect((await advice("darwin")).runtime_missing).toBe("engine.advice.build_tools");
  expect((await advice("darwin")).runtime_invalid).toBe("engine.advice.reinstall");
  expect((await advice("win32")).runtime_missing).toBe("engine.advice.reinstall");
});
