import { useEffect, useRef, useState } from "react";
import { restTimer } from "@/utils/restTimer";

export function useRestTimer() {
  const [state, setState] = useState(restTimer.snapshot);
  const owner = useRef<symbol | null>(null);
  useEffect(() => {
    const token = Symbol("rest-timer-screen");
    owner.current = token;
    const unsubscribe = restTimer.subscribe(token, setState);
    return () => { owner.current = null; unsubscribe(); };
  }, []);
  return {
    ...state,
    start: (durationMs: number) => restTimer.start(owner.current, durationMs),
    cancel: () => restTimer.cancel(owner.current),
  };
}
