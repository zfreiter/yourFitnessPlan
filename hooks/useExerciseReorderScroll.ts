import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollView, View } from "react-native";

export type ExerciseLayoutHandler = (id: string, node: View | null, source?: "ref" | "layout") => void;
type FollowRequest = { id: string; order: string };

function trace(event: string, details: Record<string, string | number | boolean | null | undefined>) {
  if (__DEV__ && process.env.EXPO_PUBLIC_REORDER_SCROLL_DEBUG === "1") {
    console.info("[exercise-follow]", JSON.stringify({ event, ...details }));
  }
}

export function useExerciseReorderScroll(ids: readonly string[]) {
  const scrollRef = useRef<ScrollView>(null);
  // ScrollView's innerViewRef prop expects a View ref (assigned on mount).
  const contentRef = useRef<View>(null!);
  const pending = useRef<FollowRequest | null>(null);
  const nodes = useRef(new Map<string, View>());
  const frame = useRef<number | null>(null);
  const layoutVersion = useRef(0);
  const offset = useRef(0);
  const viewport = useRef(0);
  const order = JSON.stringify(ids);
  const committedOrder = useRef(order);

  const clearPending = useCallback((reason: string) => {
    if (pending.current) trace("cancelled", { id: pending.current.id, reason });
    pending.current = null;
    ++layoutVersion.current;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  const cancelFollow = useCallback(() => clearPending("user-interaction"), [clearPending]);

  const scheduleMeasurement = useCallback((source: string) => {
    const request = pending.current;
    if (!request || committedOrder.current !== request.order) return;
    const node = nodes.current.get(request.id);
    if (!node) { trace("missing-node", { id: request.id, source }); return; }
    const version = ++layoutVersion.current;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    // The committed order drives measurement even when Android emits no new
    // onLayout for a reused card. Measure the latest native layout next frame.
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const valid = () => pending.current === request && committedOrder.current === request.order
        && layoutVersion.current === version && nodes.current.get(request.id) === node;
      const scroll = scrollRef.current;
      const content = contentRef.current;
      if (!valid()) return;
      if (!scroll || !content) { trace("missing-scroll-ref", { id: request.id }); return; }
      trace("measure", { id: request.id, source });
      node.measureLayout(content, (_x, y, _width, height) => {
        if (!valid()) { trace("stale-measurement", { id: request.id }); return; }
        pending.current = null;
        const top = offset.current;
        const available = viewport.current;
        let destination = top;
        if (available <= 0 || height > available || y < top || y >= top + available) destination = y;
        else if (height <= available && y + height > top + available) destination = y + height - available;
        // Tall cards align their top: a sliver of their header isn't sufficient.
        trace(destination !== top ? "scroll" : "already-visible", {
          id: request.id, y, height, offset: top, viewport: available, destination: Math.max(0, destination),
        });
        if (destination !== top) scroll.scrollTo({ y: Math.max(0, destination), animated: true });
      }, () => {
        if (valid()) { pending.current = null; trace("measure-failed", { id: request.id }); }
      });
    });
  }, []);

  useLayoutEffect(() => {
    committedOrder.current = order;
    const present = new Set<string>(JSON.parse(order));
    for (const id of nodes.current.keys()) if (!present.has(id)) nodes.current.delete(id);
    if (pending.current && pending.current.order !== order) clearPending("order-changed");
    else scheduleMeasurement("order-commit");
  }, [order, clearPending, scheduleMeasurement]);
  useEffect(() => () => {
    clearPending("unmount");
  }, [clearPending]);

  const followExercise = useCallback((id: string, updatedIds: readonly string[]) => {
    clearPending("superseded");
    if (!updatedIds.includes(id)) return;
    pending.current = { id, order: JSON.stringify(updatedIds) };
    trace("request", { id, position: updatedIds.indexOf(id) });
    // Also support a move whose form update committed before this callback.
    scheduleMeasurement("request-after-commit");
  }, [clearPending, scheduleMeasurement]);

  const onExerciseLayout: ExerciseLayoutHandler = useCallback((id, node, source = "layout") => {
    // Register host refs independently of layout events and pending requests.
    if (node) {
      nodes.current.set(id, node);
      if (pending.current?.id === id) scheduleMeasurement(source);
    } else {
      nodes.current.delete(id);
      if (pending.current?.id === id) {
        ++layoutVersion.current;
        if (frame.current !== null) cancelAnimationFrame(frame.current);
        frame.current = null;
        trace("target-detached", { id });
      }
    }
  }, [scheduleMeasurement]);

  return {
    scrollRef, contentRef, followExercise, onExerciseLayout, cancelFollow,
    onScroll: useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = event.nativeEvent.contentOffset.y;
    }, []),
    onViewportLayout: useCallback((event: LayoutChangeEvent) => {
      viewport.current = event.nativeEvent.layout.height;
    }, []),
  };
}
