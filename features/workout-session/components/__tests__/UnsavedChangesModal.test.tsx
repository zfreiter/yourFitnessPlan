import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { AccessibilityInfo } from "react-native";
import { tokens } from "@/utils/colorTheme";
import { UnsavedChangesModal, UnsavedChangesModalProps } from "../UnsavedChangesModal";

let mockMode: "light" | "dark" = "light";
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => {
  const { tokens } = require("@/utils/colorTheme");
  return { theme: { color: tokens[mockMode], spacing: tokens.spacing, fonts: tokens.fonts } };
} }));
jest.mock("react-native", () => ({
  Modal: "Modal", Pressable: "Pressable", ScrollView: "ScrollView", Text: "Text", ActivityIndicator: "ActivityIndicator",
  StyleSheet: { create: (value: unknown) => value },
  AccessibilityInfo: { setAccessibilityFocus: jest.fn() }, findNodeHandle: jest.fn(() => 42),
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
let tree: TestRenderer.ReactTestRenderer;
let props: UnsavedChangesModalProps;
const byType = (name: string) => tree.root.findByType(name as any);
const button = (label: string) => tree.root.findByProps({ accessibilityLabel: label });
const press = (node: TestRenderer.ReactTestInstance) => act(() => node.props.onPress({ stopPropagation: jest.fn() }));
const flatten = (style: any): any => Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style;
beforeEach(() => { mockMode = "light"; jest.clearAllMocks(); props = { visible: true, busy: null, onSave: jest.fn(), onContinueEditing: jest.fn(), onDiscard: jest.fn() }; });
afterEach(() => act(() => tree?.unmount()));
function render() { act(() => { tree = TestRenderer.create(<UnsavedChangesModal {...props} />); }); }

it.each(["Save Changes", "Continue Editing", "Discard Changes"])("connects %s only to its existing handler", label => {
  render(); press(button(label));
  const handlers = [props.onSave, props.onContinueEditing, props.onDiscard];
  handlers.forEach((handler, index) => expect(handler).toHaveBeenCalledTimes(index === ["Save Changes", "Continue Editing", "Discard Changes"].indexOf(label) ? 1 : 0));
});
it("uses Continue Editing for backdrop, Android Back and accessibility escape", () => {
  render(); press(tree.root.findByProps({ testID: "unsaved-changes-backdrop" }));
  act(() => byType("Modal").props.onRequestClose());
  act(() => tree.root.findByProps({ testID: "unsaved-changes-dialog" }).props.onAccessibilityEscape());
  expect(props.onContinueEditing).toHaveBeenCalledTimes(3);
  expect(props.onSave).not.toHaveBeenCalled(); expect(props.onDiscard).not.toHaveBeenCalled();
  const event = { stopPropagation: jest.fn() };
  act(() => tree.root.findByProps({ testID: "unsaved-changes-dialog" }).props.onPress(event));
  expect(event.stopPropagation).toHaveBeenCalled(); expect(props.onContinueEditing).toHaveBeenCalledTimes(3);
});
it.each(["save", "discard"] as const)("locks actions and safe dismissal while %s is pending", busy => {
  props.busy = busy; render();
  ["Save Changes", "Continue Editing", "Discard Changes"].forEach(label => { expect(button(label).props.disabled).toBe(true); press(button(label)); });
  expect(button(busy === "save" ? "Save Changes" : "Discard Changes").props.accessibilityState.busy).toBe(true);
  expect(byType("ActivityIndicator")).toBeTruthy();
  expect(tree.root.findByProps({ accessibilityLiveRegion: "polite" }).props.children).toBe(busy === "save" ? "Saving changes..." : "Discarding changes...");
  press(tree.root.findByProps({ testID: "unsaved-changes-backdrop" }));
  act(() => byType("Modal").props.onRequestClose());
  act(() => tree.root.findByProps({ testID: "unsaved-changes-dialog" }).props.onAccessibilityEscape());
  expect(props.onSave).not.toHaveBeenCalled(); expect(props.onDiscard).not.toHaveBeenCalled(); expect(props.onContinueEditing).not.toHaveBeenCalled();
});
it.each(["light", "dark"] as const)("uses %s theme contrast and responsive, scalable layout", mode => {
  mockMode = mode; render(); const colors = tokens[mode];
  expect(flatten(button("Save Changes").props.style({ pressed: false })).backgroundColor).toBe(colors.accent);
  expect(button("Save Changes").findByType("Text" as any).props.style.color).toBe(colors.textOnAccent);
  expect(button("Continue Editing").findByType("Text" as any).props.style.color).toBe(colors.textPrimary);
  expect(button("Discard Changes").findByType("Text" as any).props.style.color).toBe(colors.textDanger);
  const card = flatten(tree.root.findByProps({ testID: "unsaved-changes-dialog" }).props.style);
  expect(card).toMatchObject({ backgroundColor: colors.surface, width: "100%", maxWidth: 420 });
  expect(byType("SafeAreaView").props.edges).toEqual(["top", "bottom", "left", "right"]);
  expect(byType("ScrollView")).toBeTruthy();
  const action = flatten(button("Save Changes").props.style({ pressed: false }));
  expect(action.minHeight).toBe(48); expect(action.height).toBeUndefined();
  tree.root.findAllByType("Text" as any).forEach(text => { expect(text.props.numberOfLines).toBeUndefined(); expect(text.props.allowFontScaling).not.toBe(false); });
  expect(tree.root.findByProps({ accessibilityRole: "header" }).props.children).toBe("Unsaved Changes");
  act(() => byType("Modal").props.onShow());
  expect(AccessibilityInfo.setAccessibilityFocus).toHaveBeenCalledWith(42);
});
it("does not mount a native modal when hidden", () => { props.visible = false; render(); expect(tree.toJSON()).toBeNull(); });
