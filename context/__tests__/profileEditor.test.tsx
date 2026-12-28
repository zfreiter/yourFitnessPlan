import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import Toast from "react-native-toast-message";
import Profile from "@/app/(app)/main/settings/profile";
import HomeHeader from "@/features/home/HomeHeader";
import type { ProfileInterface } from "@/types/interfaces/types";

jest.mock("@/context/HomeContext", () => ({ useHome: () => ({ weeklyTotal: 0, monthlyTotal: 0 }) }));
const mockAuth = { user: { id: "a", full_name: null }, sessionKey: 1 };
const mockSave = jest.fn();
let mockRecord: ProfileInterface | null;
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/profileContext", () => ({
  useProfile: () => ({ profile: mockRecord, updateProfile: mockSave, isLoading: !mockRecord }),
}));
jest.mock("@/context/colorThemeContext", () => ({
  useColorTheme: () => ({ theme: { color: {}, spacing: {} } }),
}));
jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));
jest.mock("react-native", () => ({
  Text: "Text", TouchableOpacity: "TouchableOpacity", TextInput: "TextInput", View: "View",
  ScrollView: "ScrollView", StyleSheet: { create: (value: unknown) => value },
}));

const record = { id: "a", full_name: "Ada de Silva", age: 0, username: null,
  current_height: 174.25, current_weight: 72.75, created_at: "2022-01-01", updated_at: "2026-01-01" };
let tree: TestRenderer.ReactTestRenderer;
const buttons = () => tree.root.findAllByType("TouchableOpacity" as any);
const save = () => buttons()[0].props;
const field = (placeholder: string) => tree.root.findAllByType("TextInput" as any)
  .find(input => input.props.placeholder === placeholder + "...")!.props;
const edit = (name: string, value: string) => act(() => { field(name).onChangeText(value); });
async function publish(row: ProfileInterface) {
  mockRecord = row;
  await act(async () => { tree.update(<Profile />); });
}
beforeEach(async () => {
  mockRecord = null;
  mockAuth.user = { id: "a", full_name: null };
  mockAuth.sessionKey++;
  mockSave.mockReset().mockImplementation(async patch => ({ ...mockRecord, ...patch }));
  await act(async () => { tree = TestRenderer.create(<Profile />); });
});
afterEach(() => { act(() => tree.unmount()); jest.clearAllMocks(); });

it("renders HomeHeader when full_name is null", async () => {
  await act(async () => { tree.update(<HomeHeader />); });
  expect(JSON.stringify(tree.toJSON())).toContain("THIS WEEK");
});

it("waits for hydration and submits only edited fields without converting measurements", async () => {
  expect(buttons()).toHaveLength(0);
  await publish(record);
  expect(field("Last name").value).toBe("de Silva");
  expect(field("Age").value).toBe("0");
  expect(field("Height").value).toBe("174.25");
  expect(field("Weight").value).toBe("72.75");
  expect(save().disabled).toBe(true);
  await act(async () => { await save().onPress(); });
  expect(mockSave).not.toHaveBeenCalled();
  edit("Weight", "81.25");
  edit("Height", "");
  await act(async () => { await save().onPress(); });
  expect(mockSave).toHaveBeenCalledWith({ current_weight: 81.25, current_height: null });
  expect(save().disabled).toBe(true);
});

it("preserves dirty inputs during publication and keeps failed changes for retry", async () => {
  await publish(record);
  edit("Username", "edited");
  await publish({ ...record, username: "server", current_weight: 80.5 });
  expect(field("Username").value).toBe("edited");
  expect(field("Weight").value).toBe("80.5");
  mockSave.mockResolvedValueOnce(null);
  await act(async () => { await save().onPress(); });
  expect(save().disabled).toBe(false);
  expect(field("Username").value).toBe("edited");
  expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  await act(async () => { await save().onPress(); });
  expect(mockSave).toHaveBeenLastCalledWith({ username: "edited" });
  expect(save().disabled).toBe(true);
});

it("prevents duplicate presses while preserving an edit made during a save", async () => {
  await publish(record);
  edit("First name", "Mary");
  let release!: (row: ProfileInterface) => void;
  mockSave.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const press = save().onPress;
  act(() => { void press(); void press(); });
  expect(mockSave).toHaveBeenCalledTimes(1);
  expect(mockSave).toHaveBeenCalledWith({ full_name: "Mary de Silva" });
  expect(save().disabled).toBe(true);
  edit("First name", "Ada");
  const committed = { ...record, full_name: "Mary de Silva" };
  await publish(committed);
  await act(async () => release(committed));
  expect(field("First name").value).toBe("Ada");
  expect(save().disabled).toBe(false);
});

it("isolates form state and ignores stale save completion after re-login", async () => {
  await publish(record);
  edit("Username", "private");
  let release!: (row: ProfileInterface) => void;
  mockSave.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  act(() => { void save().onPress(); });
  mockAuth.sessionKey++;
  await publish({ ...record, full_name: null });
  await act(async () => release(record));
  expect(field("Username").value).toBe("");
  expect(field("First name").value).toBe("");
  expect(Toast.show).not.toHaveBeenCalled();
});
