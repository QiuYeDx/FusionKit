import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("tells a developer without ffmpeg how to get it on each system, and to reinstall a damaged one", async () => {
  const advice = async (platform: string) => {
    vi.resetModules();
    vi.stubGlobal("window", { mediaConverter: { platform } });
    return (await import("./labels")).ENGINE_ADVICE_LABELS;
  };
  expect((await advice("darwin")).runtime_missing).toBe("engine.advice.build_tools");
  expect((await advice("darwin")).runtime_invalid).toBe("engine.advice.reinstall");
  expect((await advice("win32")).runtime_missing).toBe("engine.advice.copy_tools");
  expect((await advice("win32")).runtime_invalid).toBe("engine.advice.reinstall");
});
