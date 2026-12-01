import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { useExerciseReorderScroll } from "../useExerciseReorderScroll";

jest.mock("react-native", () => ({}));
let result: ReturnType<typeof useExerciseReorderScroll>;
let tree: TestRenderer.ReactTestRenderer;
let frames: Map<number, FrameRequestCallback>;
let frameId: number;
const content = {};
const scrollTo = jest.fn();
const scroll = { scrollTo };
function Probe({ ids }: { ids: string[] }) { result = useExerciseReorderScroll(ids); return null; }
function mount(ids = ["a", "b", "c"]) {
  act(() => { tree = TestRenderer.create(<Probe ids={ids} /> as any); });
  result.scrollRef.current = scroll as any;
  result.contentRef.current = content as any;
  result.onViewportLayout({ nativeEvent: { layout: { height: 400 } } } as any);
}
function commit(ids: string[]) { act(() => tree.update(<Probe ids={ids} /> as any)); }
function frame() { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(0)); }
function node(y: number, height = 150) {
  return { measureLayout: jest.fn((_relative, success) => success(0, y, 300, height)) } as any;
}
function offset(y: number) { result.onScroll({ nativeEvent: { contentOffset: { y } } } as any); }
beforeEach(() => {
  frames = new Map(); frameId = 0; scrollTo.mockClear();
  global.requestAnimationFrame = jest.fn(callback => { frames.set(++frameId, callback); return frameId; });
  global.cancelAnimationFrame = jest.fn(id => { frames.delete(id); });
});
afterEach(() => act(() => tree?.unmount()));

it("follows a registered mounted card after reorder without a new onLayout callback", () => {
  mount();
  const measured = node(820, 180);
  result.onExerciseLayout("a", measured); // The initial mount/layout, before any move.
  result.followExercise("a", ["b", "a", "c"]);
  frame();
  expect(scrollTo).not.toHaveBeenCalled();
  commit(["b", "a", "c"]);
  frame(); // Deliberately do not emit another card layout event.
  expect(measured.measureLayout).toHaveBeenCalledTimes(1);
  expect(scrollTo).toHaveBeenCalledWith({ y: 820, animated: true });
});

it("aligns a tall card when only a sliver is visible at the bottom", () => {
  mount();
  result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]);
  result.onExerciseLayout("a", node(399, 900)); frame();
  expect(scrollTo).toHaveBeenCalledWith({ y: 399, animated: true });
});

it("waits for the committed order, ignores other IDs, and measures relative to native scroll content", () => {
  mount(); offset(600);
  const staleLayout = result.onExerciseLayout;
  result.followExercise("b", ["b", "a", "c"]);
  const measured = node(120);
  staleLayout("b", measured); frame();
  expect(measured.measureLayout).not.toHaveBeenCalled();
  commit(["b", "a", "c"]);
  result.onExerciseLayout("a", node(900));
  expect(scrollTo).not.toHaveBeenCalled();
  frame();
  expect(measured.measureLayout.mock.calls[0][0]).toBe(content);
  expect(typeof measured.measureLayout.mock.calls[0][0]).not.toBe("number");
  expect(scrollTo).toHaveBeenCalledWith({ y: 120, animated: true });
  result.onExerciseLayout("b", measured); frame();
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

it.each([
  [820, 180, 0, 820],
  [250, 200, 0, 50],
  [100, 180, 0, null],
  [200, 900, 0, 200],
  [20, 900, 350, 20],
])("uses measured y=%i height=%i at offset=%i without fixed card heights", (y, height, current, expected) => {
  mount(); offset(current);
  result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]);
  result.onExerciseLayout("a", node(y, height)); frame();
  if (expected === null) expect(scrollTo).not.toHaveBeenCalled();
  else expect(scrollTo).toHaveBeenCalledWith({ y: expected, animated: true });
});

it("rejects an older in-flight measurement when the card lays out again", () => {
  mount(); offset(500);
  result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]);
  const callbacks: Array<(...args: number[]) => void> = [];
  const measured = { measureLayout: jest.fn((_relative, success) => callbacks.push(success)) } as any;
  result.onExerciseLayout("a", measured); frame();
  result.onExerciseLayout("a", measured); frame();
  callbacks[0](0, 900, 300, 100);
  expect(scrollTo).not.toHaveBeenCalled();
  callbacks[1](0, 150, 300, 100);
  expect(scrollTo).toHaveBeenCalledWith({ y: 150, animated: true });
});

it.each(["manual touch/drag", "unrelated order change", "unmount", "newer reorder"])("invalidates pending native callbacks after %s", reason => {
  mount(); let measured!: (...args: number[]) => void;
  result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]);
  result.onExerciseLayout("a", { measureLayout: (_relative: any, success: any) => { measured = success; } } as any); frame();
  if (reason === "manual touch/drag") result.cancelFollow();
  if (reason === "unrelated order change") commit(["b", "a", "c", "new"]);
  if (reason === "unmount") act(() => tree.unmount());
  if (reason === "newer reorder") result.followExercise("c", ["b", "c", "a"]);
  measured(0, 900, 300, 180);
  expect(scrollTo).not.toHaveBeenCalled();
});

it("does not follow add/delete/edit layouts without an explicit successful reorder", () => {
  mount();
  result.onExerciseLayout("a", node(500)); frame();
  commit(["a", "new", "b", "c"]); result.onExerciseLayout("new", node(800)); frame();
  commit(["new", "b", "c"]); result.onExerciseLayout("b", node(600)); frame();
  result.onExerciseLayout("b", node(600, 900)); frame();
  expect(scrollTo).not.toHaveBeenCalled();
});

it("cancels a queued animation frame when the user starts interacting", () => {
  mount(); result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]);
  const measured = node(800);
  result.onExerciseLayout("a", measured);
  result.cancelFollow(); frame();
  expect(measured.measureLayout).not.toHaveBeenCalled();
});

it("repeatedly follows the same host ref through different committed orders without layout events", () => {
  mount();
  let y = 820;
  const measured = { measureLayout: jest.fn((_relative, success) => success(0, y, 300, 150)) } as any;
  result.onExerciseLayout("a", measured, "ref");
  result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]); frame();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 820, animated: true });
  offset(820); y = 120;
  result.followExercise("a", ["a", "b", "c"]); commit(["a", "b", "c"]); frame();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 120, animated: true });
  expect(scrollTo).toHaveBeenCalledTimes(2);
  expect(measured.measureLayout).toHaveBeenCalledTimes(2);
});

it("supports a request made after its new order has already committed", () => {
  mount(); result.onExerciseLayout("a", node(820), "ref");
  commit(["b", "a", "c"]); frame();
  expect(scrollTo).not.toHaveBeenCalled();
  result.followExercise("a", ["b", "a", "c"]); frame();
  expect(scrollTo).toHaveBeenCalledWith({ y: 820, animated: true });
});

it("waits for a replacement host ref and rejects the detached node's measurement", () => {
  mount(); let oldResult!: (...args: number[]) => void;
  result.onExerciseLayout("a", { measureLayout: (_relative: any, success: any) => { oldResult = success; } } as any, "ref");
  result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]); frame();
  result.onExerciseLayout("a", null, "ref");
  oldResult(0, 900, 300, 180);
  expect(scrollTo).not.toHaveBeenCalled();
  result.onExerciseLayout("a", node(820), "ref"); frame();
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

it("does not cancel a pending follow for programmatic scroll events", () => {
  mount(); result.onExerciseLayout("a", node(820), "ref");
  result.followExercise("a", ["b", "a", "c"]); commit(["b", "a", "c"]);
  offset(100); // onScroll must only update the offset, not cancel the request.
  frame();
  expect(scrollTo).toHaveBeenCalledWith({ y: 820, animated: true });
});
