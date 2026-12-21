import { headerSave, mockHeaderNavigation } from "@/test-utils/workoutHeader";
import React from "react";
import { createRequire } from "module";
import TestRenderer, { act } from "react-test-renderer";
import { format, addDays } from "date-fns";
import type { UseFormReturn } from "react-hook-form";
import type { CreateWorkoutForm, Workout } from "@/types/interfaces/types";
import CreateWorkout from "@/app/(app)/CreateWorkout";
import WorkoutDetails from "@/app/(app)/[workoutId]";
import { AppButton } from "@/components/button";
import TodaysWorkout from "@/features/home/TodaysWorkout/TodaysWorkout";
import CalendarIndex from "@/features/calendar/components/calendar";
import { HomeProvider, useHome } from "../HomeContext";
import { WorkoutProvider, useWorkout } from "../workoutContext";
import { getDB } from "@/services/database";
import { SCHEMA_STATEMENTS } from "@/services/schema";
import { initializeWorkoutTemplateSchema } from "@/services/workoutTemplateSchema";
import { workoutTemplateService } from "@/services/workoutTemplateService";
import { workoutService } from "@/services/workoutService";
import { exerciseService } from "@/services/exerciseService";
import { syncService } from "@/services/syncService";
import { recoveryFixture } from "@/test-utils/workoutRecoveryFixture";
import { workoutToTemplateContent } from "@/utils/workoutTemplates";

let mockForm: UseFormReturn<CreateWorkoutForm>;
let mockWorkoutId: string;
let mockBack: (event: {data: {action: {type: string}}}) => void;
const mockAlert = jest.fn();
const mockDispatch = jest.fn();
const mockPush = jest.fn();
const mockSession = (owner: string) => owner === "user";
jest.mock("../authContext", () => ({ useAuth: () => ({
  user: { id: "user" }, sessionKey: 1, isCurrentSession: mockSession,
}) }));
jest.mock("../AppInitContext", () => ({ useAppInit: () => ({ isAppInitLoading: false }) }));
jest.mock("../SyncContext", () => ({ useSync: () => ({ workoutRevision: 0 }) }));
jest.mock("../colorThemeContext", () => ({ useColorTheme: () => ({ theme: {color: {}, spacing: {}, fonts: {}} }) }));
jest.mock("@/services/database", () => ({ getDB: jest.fn() }));
jest.mock("@react-native-community/netinfo", () => ({ fetch: jest.fn() }));
jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));
jest.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", ScrollView: "ScrollView",
  Modal: "Modal", ActivityIndicator: "ActivityIndicator", KeyboardAvoidingView: "KeyboardAvoidingView",
  Platform: { OS: "android" }, StyleSheet: { create: (styles: unknown) => styles },
  AppState: { addEventListener: () => ({ remove: jest.fn() }) },
  Keyboard: { isVisible: () => false }, Alert: { alert: (...args: unknown[]) => mockAlert(...args) },
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("react-native-calendars", () => ({ Calendar: "Calendar" }));
jest.mock("expo-checkbox", () => ({ Checkbox: "Checkbox" }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-navigation/elements", () => ({ useHeaderHeight: () => 0 }));
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ ...mockHeaderNavigation, dispatch: mockDispatch }),
  usePreventRemove: (_: boolean, callback: typeof mockBack) => { mockBack = callback; },
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ workoutId: mockWorkoutId }),
  useRouter: () => ({ push: mockPush }),
  useNavigation: () => ({ setOptions: jest.fn() }),
  useFocusEffect: (callback: () => void) => require("react").useEffect(callback, [callback]),
}));
jest.mock("@/components/fabButton", () => () => null);
jest.mock("@/utils/timerDisplay", () => ({ TimerDisplay: () => null }));
jest.mock("@/features/workout-session/components/activeWorkoutSession", () => "Session");
jest.mock("@/features/home/TodaysWorkout/WorkoutCard", () => "WorkoutCard");
// Keep the actual picker, draft, completion checkbox and submit path. Substitute
// the unrelated editor controls and expose the destination form before reset.
jest.mock("@/features/create-workout/components/workoutTypePicker", () => ({
  WorkoutTypePicker: () => { mockForm = require("react-hook-form").useFormContext(); return null; },
}));
jest.mock("@/features/create-workout/components/strengthBuilder", () => ({ StrengthBuilder: () => null }));
jest.mock("@/features/create-workout/components/circuitBuilder", () => ({ CircuitBuilder: () => null }));
jest.mock("@/features/create-workout/components/cardioBuilder", () => ({ CardioBuilder: () => null }));
jest.mock("@/features/create-workout/components/openBuilder", () => ({ OpenBuilder: () => null }));
jest.mock("@/features/create-workout/components/addExerciseModal", () => ({ AddExerciseModal: () => null }));
jest.mock("@/features/create-workout/components/descriptionInput", () => ({ DescriptionInput: () => null }));
jest.mock("@/features/create-workout/components/dateTimePicker", () => ({ DateTimePickerInput: () => null }));
jest.mock("@/features/create-workout/components/durationWheelPicker", () => () => null);
jest.mock("@/features/create-workout/components/perceivedEffort", () => ({ PerceivedEffortInput: () => null }));

const { DatabaseSync } = createRequire(__filename)("node:sqlite");
let sqlite: any;
let tree: TestRenderer.ReactTestRenderer;
let api: ReturnType<typeof useWorkout>;
let totals: ReturnType<typeof useHome>;
function Probe() {
  api = useWorkout();
  totals = useHome();
  return null;
}
function Screens({details = false}) {
  return <WorkoutProvider>
    <HomeProvider><Probe /><TodaysWorkout /><CalendarIndex /></HomeProvider>
    {details ? <WorkoutDetails /> : <CreateWorkout />}
  </WorkoutProvider>;
}

beforeEach(async () => {
  jest.clearAllMocks();
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  SCHEMA_STATEMENTS.forEach(sql => sqlite.exec(sql));
  const db: any = {
    execAsync: async (sql: string) => sqlite.exec(sql),
    runAsync: async (sql: string, args: unknown[] = []) => sqlite.prepare(sql).run(...args),
    getFirstAsync: async (sql: string, args: unknown[] = []) => sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, args: unknown[] = []) => sqlite.prepare(sql).all(...args),
    withExclusiveTransactionAsync: async (task: (transaction: unknown) => Promise<void>) => {
      sqlite.exec("BEGIN EXCLUSIVE");
      try { await task(db); sqlite.exec("COMMIT"); }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  jest.mocked(getDB).mockResolvedValue(db);
  await initializeWorkoutTemplateSchema(db);
  sqlite.exec(`INSERT INTO profiles (id) VALUES ('user');
    INSERT INTO exercises (id,name) VALUES ('catalog','Movement');
    INSERT INTO exercise_unit_combinations (exercise_id,unit_combination) VALUES ('catalog','reps||weight||time||distance');`);
  jest.spyOn(workoutService, "insertWorkout");
  jest.spyOn(syncService, "sync");
  jest.spyOn(syncService, "pushToSupabase");
  jest.spyOn(syncService, "pullFromSupabase");
  jest.spyOn(syncService, "refreshWorkouts");
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  sqlite.close();
  const remote = [syncService.sync, syncService.pushToSupabase, syncService.pullFromSupabase, syncService.refreshWorkouts];
  try { for (const action of remote) expect(action).not.toHaveBeenCalled(); }
  finally { jest.restoreAllMocks(); }
});

const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
const calendar = () => tree.root.findByType(host("Calendar"));
const cards = (screen: typeof TodaysWorkout | typeof CalendarIndex) =>
  tree.root.findByType(screen).findAllByType(host("WorkoutCard")).map(card => card.props.workout.id);
const rows = () => sqlite.prepare("SELECT id, scheduled_datetime, is_completed FROM workouts").all();
async function press(title: string) {
  const button = tree.root.findAllByType(AppButton).find(node => node.props.title === title)!;
  expect(button.props.disabled).not.toBe(true);
  await act(async () => button.props.onPress());
}
async function submit() {
  const button = headerSave();
  expect(button.props.disabled).toBe(false);
  await act(async () => button.props.onPress());
}
async function applyTemplate(type: "strength" | "cardio" | "circuit", tomorrow = false) {
  const source = recoveryFixture(type);
  if (type === "cardio") source.exercises = [];
  else source.cardio_entries = [];
  const template = await workoutTemplateService.create("user", {name: "Plan", content: workoutToTemplateContent(source)});
  await act(async () => { tree = TestRenderer.create(<Screens />); });
  mockWorkoutId = mockForm.getValues("id");
  const day = addDays(new Date(), tomorrow ? 1 : 0);
  day.setHours(21, 15, 0, 0);
  const scheduled = day.toISOString();
  act(() => mockForm.setValue("scheduled_datetime", scheduled));
  await press("Use Template");
  await press("Preview Plan");
  await press("Apply template");
  expect(mockForm.getValues()).toMatchObject({
    id: mockWorkoutId, scheduled_datetime: scheduled, workoutType: type, is_completed: 0, completed_at: null,
  });
  expect(rows()).toEqual([]);
  expect(api.workouts).toEqual([]);
  expect(workoutService.insertWorkout).not.toHaveBeenCalled();
  return {template, scheduled, localDay: format(day, "yyyy-MM-dd")};
}

describe.each(["strength", "cardio", "circuit"] as const)("%s template", type => {
  it.each([false, true])("publishes today's hydrated workout immediately (completed %s)", async completed => {
    const {template, scheduled, localDay} = await applyTemplate(type);
    if (completed) act(() => tree.root.findByType(host("Checkbox")).props.onValueChange(true));
    await submit();
    expect(workoutService.insertWorkout).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual([{id: mockWorkoutId, scheduled_datetime: scheduled, is_completed: Number(completed)}]);
    expect(mockPush).toHaveBeenCalledWith("/(app)/main/home");
    expect(cards(TodaysWorkout)).toEqual([mockWorkoutId]);
    expect(cards(CalendarIndex)).toEqual([mockWorkoutId]);
    expect(calendar().props.markedDates[localDay].dots).toHaveLength(1);
    expect(totals).toEqual({weeklyTotal: Number(completed), monthlyTotal: Number(completed)});
    expect(await workoutTemplateService.get("user", template.id)).toEqual(template);
    await act(async () => tree.update(<Screens details />));
    const detail: Workout = tree.root.findByType(host("Session")).props.workout;
    expect(detail.id).toBe(mockWorkoutId);
    expect(detail.workoutType).toBe(type);
    expect(detail.exercises).toHaveLength(template.content.exercises.length);
    expect(detail.cardio_entries).toHaveLength(template.content.cardio_entries.length);
    expect(detail.circuit_rounds).toHaveLength(template.content.circuit_rounds.length);
  });
});

it("shows tomorrow's workout only on the selected calendar date", async () => {
  const {localDay} = await applyTemplate("strength", true);
  act(() => tree.root.findByType(host("Checkbox")).props.onValueChange(true));
  await submit();
  expect(cards(TodaysWorkout)).toEqual([]);
  expect(cards(CalendarIndex)).toEqual([]);
  expect(calendar().props.markedDates[localDay].dots).toHaveLength(1);
  act(() => calendar().props.onDayPress({dateString: localDay}));
  expect(cards(CalendarIndex)).toEqual([mockWorkoutId]);
  expect(totals).toEqual({weeklyTotal: 0, monthlyTotal: 0});
});

it("reacts to committed completion, reversal, rescheduling and deletion without sync", async () => {
  const {scheduled} = await applyTemplate("strength");
  await submit();
  const update = async (changes: Partial<Workout>, expected: number) => {
    await act(async () => {
      const result = await api.saveWorkoutToDb("user", changes, [], mockWorkoutId, api.workouts[0]);
      expect(result.success).toBe(true);
    });
    expect(totals).toEqual({weeklyTotal: expected, monthlyTotal: expected});
  };
  await update({is_completed: 1}, 1);
  await update({is_completed: 0}, 0);
  await update({is_completed: 1}, 1);
  await update({scheduled_datetime: addDays(new Date(scheduled), 1).toISOString()}, 0);
  expect(cards(TodaysWorkout)).toEqual([]);
  await update({scheduled_datetime: scheduled}, 1);
  expect(cards(TodaysWorkout)).toEqual([mockWorkoutId]);
  await act(async () => {
    expect((await api.deleteWorkout("user", mockWorkoutId)).success).toBe(true);
  });
  expect(rows()).toEqual([]);
  expect(cards(TodaysWorkout)).toEqual([]);
  expect(totals).toEqual({weeklyTotal: 0, monthlyTotal: 0});
});

it("publishes nothing when a child write rolls back the workout transaction", async () => {
  await applyTemplate("circuit");
  act(() => tree.root.findByType(host("Checkbox")).props.onValueChange(true));
  jest.spyOn(exerciseService, "insertWorkoutExercises").mockRejectedValueOnce(new Error("write failed"));
  await submit();
  expect(workoutService.insertWorkout).toHaveBeenCalledTimes(1);
  expect(rows()).toEqual([]);
  expect(api.workouts).toEqual([]);
  expect(totals).toEqual({weeklyTotal: 0, monthlyTotal: 0});
  expect(mockPush).not.toHaveBeenCalled();
});

it("discards a template draft without inserting a workout", async () => {
  await applyTemplate("circuit");
  act(() => mockBack({data: {action: {type: "GO_BACK"}}}));
  await act(async () => mockAlert.mock.calls[0][2][1].onPress());
  expect(mockDispatch).toHaveBeenCalledWith({type: "GO_BACK"});
  expect(workoutService.insertWorkout).not.toHaveBeenCalled();
  expect(rows()).toEqual([]);
  expect(api.workouts).toEqual([]);
});
