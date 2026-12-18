import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import TrainingStatsForm from "@/app/(app)/main/settings/trainingStats";
import { formatWeight } from "@/utils/unitSystemConversions";

const mockSave = jest.fn();
const mockPreferences = {user_id: "user", unit_system: "metric"};
const mockMaxes = {squat_1rm: {one_rep_max: 0, tested_date: null}};

jest.mock("react-native", () => ({
  View: "View", TextInput: "TextInput", Text: "Text", Pressable: "Pressable",
  ScrollView: "ScrollView", StyleSheet: {create: (styles: unknown) => styles},
}));
jest.mock("@react-native-community/datetimepicker", () => () => null);
jest.mock("../repMaxModal", () => "RepMaxModal");
jest.mock("@/context/colorThemeContext", () => ({
  useColorTheme: () => ({theme: {color: {}, spacing: {}, fonts: {}}}),
}));
jest.mock("@/context/userPreferenceContext", () => ({
  useUserPreference: () => ({userPreferences: mockPreferences}),
}));
jest.mock("@/context/maxLiftContext", () => ({
  useMaxLift: () => ({exerciseMaxes: mockMaxes, isMaxLiftLoading: false, insertMaxLifts: mockSave}),
}));

it.each(["metric", "us"])("loads, edits and saves decimal training weights in %s units", async system => {
  mockPreferences.unit_system = system;
  const factor = system === "us" ? 0.453592 : 1;
  mockMaxes.squat_1rm.one_rep_max = 102.5 * factor;
  mockSave.mockClear();
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<TrainingStatsForm />); });
  const squat = () => tree.root.findAllByType("TextInput" as any)[0];
  expect(squat().props.value).toBe("102.5");
  act(() => squat().props.onChangeText("135."));
  expect(squat().props.value).toBe("135.");
  act(() => squat().props.onChangeText("135.75"));
  const save = tree.root.findAllByType("Pressable" as any).find(node =>
    node.findAllByType("Text" as any).some(text => text.props.children === "Save Training Stats"));
  await act(async () => { await save!.props.onPress(); });
  expect(mockSave).toHaveBeenCalledWith("user", expect.objectContaining({squat_1rm: 135.75 * factor}),
    expect.objectContaining({squat_1rm: true}));
  expect(formatWeight(135.75, system as "metric" | "us")).toBe(system === "us" ? "135.75 lbs" : "135.75 kg");
  act(() => tree.unmount());
});
