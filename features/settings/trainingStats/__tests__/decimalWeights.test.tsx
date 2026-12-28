import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import TrainingStatsForm from "@/app/(app)/main/settings/trainingStats";
import { formatWeight } from "@/utils/unitSystemConversions";

const mockSave = jest.fn();
const mockPreferences = {user_id: "user", unit_system: "metric"};
let mockSession = 1;
let mockMaxes = {squat_1rm: {one_rep_max: 0, tested_date: '2026-01-01'}};

jest.mock("react-native", () => ({
  Platform: { OS: "ios" }, View: "View", TextInput: "TextInput", Text: "Text", Pressable: "Pressable",
  ScrollView: "ScrollView", StyleSheet: {create: (styles: unknown) => styles},
}));
jest.mock("@react-native-community/datetimepicker", () => "DatePicker");
jest.mock("../repMaxModal", () => "RepMaxModal");
jest.mock("@/context/colorThemeContext", () => ({
  useColorTheme: () => ({theme: {color: {}, spacing: {}, fonts: {}}}),
}));
jest.mock("@/context/userPreferenceContext", () => ({
  useUserPreference: () => ({userPreferences: mockPreferences}),
}));
jest.mock("@/context/maxLiftContext", () => ({
  useMaxLift: () => ({sessionKey: mockSession, exerciseMaxes: mockMaxes, isMaxLiftLoading: false, insertMaxLifts: mockSave}),
}));

it.each(["metric", "us"])("loads, edits and saves decimal training weights in %s units", async system => {
  mockPreferences.unit_system = system;
  const factor = system === "us" ? 0.453592 : 1;
  mockMaxes.squat_1rm.one_rep_max = 102.5 * factor;
  mockSave.mockReset().mockResolvedValue({success:true});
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

describe("training history edits", () => {
  let tree: TestRenderer.ReactTestRenderer;
  const inputs = () => tree.root.findAllByType("TextInput" as any);
  const buttons = () => tree.root.findAllByType("Pressable" as any);
  const save = () => buttons().find(node => node.findAllByType("Text" as any)
    .some(text => text.props.children === "Save Training Stats"))!.props;
  const edit = (value: string, index = 0) => act(() => { inputs()[index].props.onChangeText(value); });
  const submit = async () => { await act(async () => { await save().onPress(); }); };
  const publish = async (weight: number) => {
    mockMaxes = {squat_1rm:{one_rep_max:weight,tested_date:"2026-01-01"}};
    await act(async () => { tree.update(<TrainingStatsForm />); });
  };
  beforeEach(async () => {
    mockPreferences.unit_system = "metric";
    mockSave.mockReset().mockResolvedValue({success:true});
    mockMaxes = {squat_1rm:{one_rep_max:100,tested_date:"2026-01-01"}};
    await act(async () => { tree = TestRenderer.create(<TrainingStatsForm />); });
  });
  afterEach(() => { act(() => tree.unmount()); });

  it("skips unchanged and equivalent weights and rejects incomplete or cleared edits", async () => {
    expect(save().disabled).toBe(true);
    await submit();
    edit("100.00");
    await submit();
    edit("");
    await submit();
    edit("0");
    await submit();
    edit("100");
    edit("80",1);
    await submit();
    expect(mockSave).not.toHaveBeenCalled();
    expect(inputs()[1].props.value).toBe("80");
  });

  it("appends date-only edits with the exact stored metric weight", async () => {
    mockPreferences.unit_system = "us";
    await publish(90.12345678912345);
    act(() => { buttons()[0].props.onPress(); });
    act(() => { tree.root.findByType("DatePicker" as any).props.onChange({},new Date(2026,1,2)); });
    await submit();
    expect(mockSave).toHaveBeenCalledWith("user",
      {squat_1rm:90.12345678912345,squat_tested_date:"2026-02-02"},{squat_1rm:true});
  });

  it("preserves edits after failed persistence and allows explicit retry", async () => {
    mockSave.mockResolvedValueOnce({success:false});
    edit("112");
    await submit();
    expect(inputs()[0].props.value).toBe("112");
    expect(save().disabled).toBe(false);
    await submit();
    expect(mockSave).toHaveBeenCalledTimes(2);
  });

  it("keeps newer edits across publication and prevents duplicate submissions", async () => {
    let release!: () => void;
    mockSave.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({success:true}); }));
    edit("110");
    await publish(105);
    expect(inputs()[0].props.value).toBe("110");
    let first!: Promise<void>;
    act(() => { const press = save().onPress; first = press(); void press(); });
    expect(mockSave).toHaveBeenCalledTimes(1);
    edit("115");
    await publish(110);
    await act(async () => { release(); await first; });
    expect(inputs()[0].props.value).toBe("115");
    expect(save().disabled).toBe(false);
    edit("110");
    expect(save().disabled).toBe(true);
  });

  it("isolates dirty values across a new session", async () => {
    edit("120");
    mockSession++;
    await publish(75);
    expect(inputs()[0].props.value).toBe("75");
    expect(save().disabled).toBe(true);
  });
});
