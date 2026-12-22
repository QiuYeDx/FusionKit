import { memo, useRef, type ComponentType } from "react";

type Call = (...args: unknown[]) => unknown;

/**
 * A panel that redraws only when what it shows changes. An editor redraws with every step of the
 * playhead and makes its callbacks anew each time; the panel gets the same ones, which call the latest.
 */
export function settled<P extends object>(Component: ComponentType<P>) {
  const Inner = memo(Component) as unknown as ComponentType<P>;
  return function Settled(props: P) {
    const latest = useRef(props);
    latest.current = props;
    const calls = useRef<Record<string, Call>>({}).current;
    const next = { ...props } as Record<string, unknown>;
    for (const key in next) {
      if (typeof next[key] === "function") next[key] = calls[key] ??= (...args) => (latest.current as Record<string, Call>)[key](...args);
    }
    return <Inner {...next as P} />;
  };
}
