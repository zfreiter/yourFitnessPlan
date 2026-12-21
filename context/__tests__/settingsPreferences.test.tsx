import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Toast from "react-native-toast-message";
import Preferences from "@/app/(app)/main/settings/preferences";
import { ColorThemeProvider, useColorTheme } from "../colorThemeContext";
import { normalizePreferences } from "@/services/preferenceValues";
import type { UserPreferences, UserPreferencesUpdate } from "@/types/interfaces/types";
import { tokens } from "@/utils/colorTheme";

const mockAuth = { user: { id: "a" } as { id: string } | null, sessionKey: 1, isLoading: false };
const mockSave = jest.fn();
const mockUpsert = jest.fn();
let mockRecord: UserPreferences | null;
let mockLoading = false;
let mockFocused = true;
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/AppInitContext", () => ({ useAppInit: () => ({ isDbReady: true }) }));
jest.mock("@/context/userPreferenceContext", () => ({
  useUserPreference: () => ({ isLoading: mockLoading, userPreferences: mockRecord, updateUserPreferences: mockSave }),
}));
jest.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => ({ upsert: mockUpsert }) } }));
jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn().mockResolvedValue("light"), setItem: jest.fn(),
}));
jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));
jest.mock("react-native-radio-buttons-group", () => "RadioGroup");
jest.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", Switch: "Switch", ScrollView: "ScrollView",
  ActivityIndicator: "ActivityIndicator", StyleSheet: { create: (styles: unknown) => styles },
  useColorScheme: () => "light",
}));
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => () => void) => {
    const focused = mockFocused;
    require("react").useEffect(() => focused ? effect() : undefined, [focused, effect]);
  },
}));

let tree: TestRenderer.ReactTestRenderer;
let committed: string;
function Screen() {
  committed = useColorTheme().themePreference;
  return <Preferences />;
}
const view = () => <ColorThemeProvider><Screen /></ColorThemeProvider>;
const render = async () => { await act(async () => { tree.update(view()); }); };
const nodes = (type: string) => tree.root.findAllByType(type as any);
const save = () => nodes("Pressable")[0].props;
const radio = (id: string) => nodes("RadioGroup").find(node =>
  node.props.radioButtons.some((item: { id: string }) => item.id === id))!.props;
const select = (id: string) => act(() => { radio(id).onPress(id); });
const submit = async () => { await act(async () => { await save().onPress(); }); };
const blur = async () => { mockFocused = false; await render(); };
const record = (id = "a") => normalizePreferences(id, { user_id: id, default_workout_visibility: "shareable", email_tips: true });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockAuth.user = { id: "a" };
  mockAuth.sessionKey++;
  mockLoading = true;
  mockFocused = true;
  mockRecord = null;
  mockUpsert.mockResolvedValue({ error: null });
  mockSave.mockImplementation(async (patch: UserPreferencesUpdate) => {
    mockRecord = { ...mockRecord!, ...patch };
    tree.update(view());
    return "saved";
  });
  await act(async () => { tree = TestRenderer.create(view()); });
});
afterEach(() => { act(() => tree.unmount()); });
async function hydrate() {
  mockRecord = record();
  mockLoading = false;
  await render();
}

it("waits for the owner's saved values and skips unchanged submissions", async () => {
  expect(nodes("Pressable")).toHaveLength(0);
  mockRecord = record("b");
  mockLoading = false;
  await render();
  expect(nodes("Pressable")).toHaveLength(0);
  await hydrate();
  expect(radio("private").selectedId).toBe("shareable");
  expect(nodes("Switch").at(-1)!.props.value).toBe(true);
  expect(save().disabled).toBe(true);
  await submit();
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockUpsert).not.toHaveBeenCalled();
});

it("keeps edits, refreshes untouched fields and sends only changed values including false", async () => {
  await hydrate();
  select("brzycki");
  act(() => { nodes("Switch").at(-1)!.props.onValueChange(false); });
  mockRecord = { ...mockRecord!, rm_formula: "lombardi", default_workout_visibility: "private" };
  await render();
  expect(radio("private").selectedId).toBe("private");
  expect(radio("brzycki").selectedId).toBe("brzycki");
  await submit();
  expect(mockSave).toHaveBeenCalledWith({ user_id: "a", rm_formula: "brzycki", email_tips: false });
  expect(save().disabled).toBe(true);
  await submit();
  expect(mockSave).toHaveBeenCalledTimes(1);
  expect(mockUpsert).not.toHaveBeenCalled();
});

it("guards rapid taps and retains a newer revert across publication before resolution", async () => {
  await hydrate();
  select("private");
  const pending = deferred<string>();
  mockSave.mockReturnValueOnce(pending.promise);
  const press = save().onPress;
  act(() => { void press(); void press(); });
  expect(mockSave).toHaveBeenCalledTimes(1);
  expect(save().accessibilityState).toEqual({ disabled: true, busy: true });
  select("shareable");
  mockRecord = { ...mockRecord!, default_workout_visibility: "private", rm_formula: "lombardi" };
  await render();
  await act(async () => pending.resolve("saved"));
  expect(radio("private").selectedId).toBe("shareable");
  expect(radio("epley").selectedId).toBe("lombardi");
  expect(save().disabled).toBe(false);
  await submit();
  expect(mockSave).toHaveBeenLastCalledWith({ user_id: "a", default_workout_visibility: "shareable" });
});

it("uses the confirmed patch until the persisted row arrives and preserves subsequent edits", async () => {
  await hydrate();
  select("private");
  mockSave.mockResolvedValueOnce("saved");
  await submit();
  expect(save().disabled).toBe(true);
  select("shareable");
  mockRecord = { ...mockRecord!, default_workout_visibility: "private", rm_formula: "brzycki" };
  await render();
  expect(radio("private").selectedId).toBe("shareable");
  expect(radio("epley").selectedId).toBe("brzycki");
  expect(save().disabled).toBe(false);
});

it.each(["saved", "failed"])("ends preview on blur during a %s write", async result => {
  await hydrate();
  select("dark");
  const pending = deferred<string>();
  mockSave.mockReturnValueOnce(pending.promise);
  act(() => { void save().onPress(); });
  await blur();
  await act(async () => pending.resolve(result));
  const expected = result === "saved" ? "dark" : "light";
  expect(radio("dark").selectedId).toBe(expected);
  expect(committed).toBe(expected);
});

it("keeps a failed preview for retry, then restores the latest saved theme on blur", async () => {
  await hydrate();
  select("dark");
  expect(nodes("View")[0].props.style[1].backgroundColor).toBe(tokens.dark.background);
  expect(committed).toBe("light");
  mockSave.mockResolvedValueOnce("failed");
  await submit();
  expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(save().disabled).toBe(false);
  await submit();
  expect(mockUpsert).toHaveBeenCalledWith({ user_id: "a", theme: "dark" });
  expect(committed).toBe("dark");
  expect(save().disabled).toBe(true);
  select("light");
  await blur();
  expect(radio("dark").selectedId).toBe("dark");
  expect(committed).toBe("dark");
  expect(mockUpsert).toHaveBeenCalledTimes(1);
});

it("cancels preview without storage or remote writes", async () => {
  await hydrate();
  select("dark");
  await blur();
  expect(radio("dark").selectedId).toBe("light");
  expect(save().disabled).toBe(true);
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(mockSave).not.toHaveBeenCalled();
});

it.each(["storage", "remote"])("reports a %s theme failure without repeating the SQLite write on retry", async failure => {
  await hydrate();
  select("dark");
  if (failure === "storage") jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("disk"));
  else mockUpsert.mockResolvedValueOnce({ error: new Error("offline") });
  await submit();
  expect(Toast.show).toHaveBeenCalledTimes(1);
  expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  expect(save().disabled).toBe(false);
  await submit();
  expect(mockSave).toHaveBeenCalledTimes(1);
  expect(Toast.show).toHaveBeenLastCalledWith(expect.objectContaining({ type: "success" }));
  expect(save().disabled).toBe(true);
});

it.each(["b", "a", null])("ignores an expired save after session change to %s", async id => {
  await hydrate();
  select("dark");
  select("private");
  const pending = deferred<string>();
  mockSave.mockReturnValueOnce(pending.promise);
  act(() => { void save().onPress(); });
  mockAuth.user = id ? { id } : null;
  mockAuth.sessionKey++;
  mockRecord = id ? record(id) : null;
  await render();
  await act(async () => pending.resolve("saved"));
  if (id) {
    expect(radio("private").selectedId).toBe("shareable");
    expect(radio("dark").selectedId).toBe("light");
    expect(save().disabled).toBe(true);
  } else expect(nodes("Pressable")).toHaveLength(0);
  expect(Toast.show).not.toHaveBeenCalled();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
});

it("stops a stale theme callback between device storage and remote persistence", async () => {
  await hydrate();
  select("dark");
  const pending = deferred<void>();
  jest.mocked(AsyncStorage.setItem).mockReturnValueOnce(pending.promise);
  await act(async () => { void save().onPress(); });
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
  mockAuth.user = { id: "b" };
  mockAuth.sessionKey++;
  mockRecord = record("b");
  await render();
  await act(async () => pending.resolve());
  expect(mockUpsert).not.toHaveBeenCalled();
  expect(Toast.show).not.toHaveBeenCalled();
  expect(committed).toBe("light");
});
