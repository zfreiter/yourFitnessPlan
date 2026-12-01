import { Alert, View, Text, TextInput, Pressable, StyleSheet } from "react-native";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Ionicons } from "@expo/vector-icons";
import { buildExerciseMovementBlocks, ExerciseMovementBlock } from "@/utils/exerciseOrdering";
import { useColorTheme } from "@/context/colorThemeContext";
import { useFormContext, useForm, useWatch } from "react-hook-form";
import type { UseFieldArrayAppend } from "react-hook-form";
import { CircuitRound, CreateCircuitForm, CreateWorkoutForm, Exercise } from "@/types/interfaces/types";
import { AddCircuitModal } from "./addCircuitModal";
import { useWorkoutExercisesFieldArray } from "@/hooks/useCreateWorkoutExercisesFieldArray";
import { ExerciseCard } from "./exerciseCard";
import { assignCircuitColorSlots, circuitAccent, circuitColor } from "@/utils/circuitColors";
import { AppButton } from "@/components/button";
import type { ExerciseLayoutHandler } from "@/hooks/useExerciseReorderScroll";

function GroupedCircuit({ id, anchorId, color, backgroundColor, onExerciseLayout, children }: {
  id: string;
  anchorId: string;
  color: string;
  backgroundColor: string;
  onExerciseLayout?: ExerciseLayoutHandler;
  children: ReactNode;
}) {
  const layoutRef = useRef<View | null>(null);
  const registerLayoutRef = useCallback((node: View | null) => {
    layoutRef.current = node;
    onExerciseLayout?.(anchorId, node, "ref");
  }, [anchorId, onExerciseLayout]);

  // Block moves report the first exercise ID. Measure from the wrapper so
  // aligning that ID also keeps the header and move controls in the viewport.
  return <View ref={registerLayoutRef} collapsable={onExerciseLayout ? false : undefined}
    onLayout={onExerciseLayout ? () => {
      if (layoutRef.current) onExerciseLayout(anchorId, layoutRef.current, "layout");
    } : undefined}
    testID={`circuit-group-${id}`} style={[styles.circuitGroup, {borderColor: color, backgroundColor}]}>
    {children}
  </View>;
}

export function CircuitBuilder({ renderAddExercise, onExerciseMoved, onExerciseLayout, templateEditing, trackingCatalog, groupedPresentation = templateEditing }: {
  templateEditing?: boolean;
  groupedPresentation?: boolean;
  trackingCatalog?: ReadonlyMap<string, Exercise>;
  renderAddExercise?: (append: UseFieldArrayAppend<CreateWorkoutForm, "exercises">) => ReactNode;
  onExerciseMoved?: (id: string) => void;
  onExerciseLayout?: ExerciseLayoutHandler;
} = {}) {
  const { theme } = useColorTheme();
  const { control, getValues: getWorkoutValues, setValue } = useFormContext<CreateWorkoutForm>();
  const [emptyCircuit, setEmptyCircuit] = useState<CircuitRound>();
  const [addingToCircuit, setAddingToCircuit] = useState<CircuitRound>();
  const {
    fields: workoutExercises,
    remove: removeExercise,
    append: appendExercise,
    appendToCircuit,
    moveCircuitMember,
    removeTemplateExercise,
    moveCircuitBlock,
    moveBlock,
  } = useWorkoutExercisesFieldArray();

  const watchedExercises = useWatch({
    control,
    name: "exercises",
  });
  const watchedCircuits = useWatch({ control, name: "circuit_rounds" });
  const previousSlots = useRef(new Map<string, number>());
  const slots = assignCircuitColorSlots((watchedCircuits ?? []).map(circuit => circuit.id), previousSlots.current);
  useLayoutEffect(() => { previousSlots.current = slots; }, [slots]);
  const accentFor = (id: string) => {
    const slot = slots.get(id);
    return groupedPresentation && slot !== undefined ? circuitAccent(slot, theme.color.surface) : circuitColor(id, theme.color.surface);
  };
  const emptyCircuits = (watchedCircuits ?? []).filter(circuit => !(watchedExercises ?? []).some(exercise =>
    exercise.group_type === "circuit" && (exercise.circuit_id === circuit.id || exercise.group_id === circuit.id)));
  const deleteButton = (circuitId: string, label: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${label}`}
      style={({ pressed }) => [styles.action, { opacity: pressed ? 0.7 : 1 }]}
      onPress={() => Alert.alert(`Delete ${label}?`, templateEditing
        ? "This removes the circuit and all its exercises and sets from this template draft."
        : "This removes the circuit and all its exercises and sets. Changes are saved when you save the workout.", [
        { text: "Cancel", style: "cancel" },
        { text: "Delete circuit", style: "destructive", onPress: () => {
          const indices = (getWorkoutValues("exercises") ?? []).flatMap((exercise, index) =>
            exercise.group_type === "circuit" && (exercise.circuit_id === circuitId || exercise.group_id === circuitId) ? [index] : []);
          if (indices.length) removeExercise(indices);
          setValue("circuit_rounds", (getWorkoutValues("circuit_rounds") ?? []).filter(circuit => circuit.id !== circuitId), { shouldDirty: true });
        } },
      ])}>
      <Ionicons name="trash-outline" size={20} color={theme.color.danger} />
    </Pressable>
  );
  let blocks: ExerciseMovementBlock[] = [];
  let orderingError: string | undefined;
  try {
    blocks = buildExerciseMovementBlocks(watchedExercises ?? []);
    for (const block of blocks) {
      if (block.type !== "circuit") continue;
      const circuit = watchedCircuits?.find(round => round.id === block.id);
      if (!circuit || circuit.workout_id !== block.exercises[0].workout_id ||
          circuit.round_number !== block.exercises[0].round_number) {
        throw new Error("Circuit exercises do not match their circuit settings");
      }
    }
  } catch (error) {
    blocks = [];
    orderingError = error instanceof Error ? error.message : "Invalid circuit grouping";
  }
  const circuitLabels = new Map<string, string>();
  const blockStarts = new Map(blocks.map((block, index) => [block.exercises[0].id, index]));
  blocks.forEach(block => {
    if (block.type === "circuit") {
      circuitLabels.set(block.exercises[0].id, `Circuit ${circuitLabels.size + 1}`);
    }
  });
  const movementControls = (blockIndex: number, label: string, circuit: boolean) =>
    (["up", "down"] as const).map(direction => {
      const target = blocks[blockIndex + (direction === "up" ? -1 : 1)];
      const disabled = !target || (!renderAddExercise && target.type !== "circuit");
      return (
        <Pressable key={direction}
          accessibilityRole="button"
          accessibilityLabel={`Move ${label} ${direction}`}
          accessibilityHint={circuit ? "Moves all exercises in this circuit together" : "Moves the whole exercise group"}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => {
            const movedId = renderAddExercise ? moveBlock(blockIndex, direction) : moveCircuitBlock(blockIndex, direction);
            if (movedId) onExerciseMoved?.(movedId);
          }}
          style={({ pressed }) => [styles.action, { opacity: disabled ? 0.35 : pressed ? 0.7 : 1 }]}>
          <Ionicons name={direction === "up" ? "chevron-up-circle-outline" : "chevron-down-circle-outline"}
            size={22} color={theme.color.textPrimary} />
        </Pressable>
      );
    });

  const renderExercise = (index: number, controls?: ReactNode, header?: ReactNode, accent?: string, useGroupBounds = false) => {
    const exercise = watchedExercises?.[index];
    const field = workoutExercises[index];
    if (!exercise || !field) return null;
    const memberControls = templateEditing && exercise.circuit_id
      ? (["up", "down"] as const).map(direction => {
        if (watchedExercises?.[index + (direction === "up" ? -1 : 1)]?.circuit_id !== exercise.circuit_id) return null;
        return <Pressable key={direction} accessibilityRole="button" accessibilityLabel={`Move ${exercise.exercise_name} ${direction} within circuit`}
          style={styles.action} onPress={() => {
            const id = moveCircuitMember(index, direction);
            if (id) onExerciseMoved?.(id);
          }}>
          <Ionicons name={direction === "up" ? "chevron-up-circle-outline" : "chevron-down-circle-outline"} size={22} color={theme.color.textPrimary} />
        </Pressable>;
      }) : undefined;
    return <ExerciseCard key={field.id} exercise={exercise} exerciseOrder={index}
      onExerciseLayout={useGroupBounds ? undefined : onExerciseLayout} templateEditing={templateEditing}
      catalogExercise={trackingCatalog?.get(exercise.exercise_id)}
      onDelete={() => (templateEditing ? removeTemplateExercise : removeExercise)(index)}
      movementControls={controls ?? memberControls} groupHeader={header} circuitAccentColor={accent} />;
  };

  const circuitHeader = (id: string, label: string, color: string, controls?: ReactNode, empty = false) =>
    <View style={styles.header}>
      <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="tail" style={[styles.heading, {color}]}>{empty ? `${label} (empty)` : label}</Text>
      <View style={styles.actions}>
        {controls}
        {deleteButton(id, label)}
      </View>
    </View>;

  const {
    control: circuitControl,
    reset,
    getValues,
  } = useForm<CreateCircuitForm>({
    defaultValues: {
      rounds: 3,
      restAfterRound: 30,
      notes: "",
      exercises: [],
    },
  });

  return (
    <View style={{ flex: 1 }}>
      {renderAddExercise?.(appendExercise)}
      <AddCircuitModal
        control={circuitControl}
        reset={reset}
        getCircuitValues={getValues}
        appendExercise={addingToCircuit ? appendToCircuit : appendExercise}
        emptyCircuit={emptyCircuit}
        addingToCircuit={addingToCircuit}
        onClosed={() => { setEmptyCircuit(undefined); setAddingToCircuit(undefined); }}
      />

      <View
        style={{
          marginTop: workoutExercises.length > 0 ? theme.spacing.lg : 0,
          gap: theme.spacing.lg,
        }}
      >
        {orderingError && (
          <Text accessibilityRole="alert" style={{ color: theme.color.textSecondary }}>
            Circuit movement is unavailable: {orderingError}
          </Text>
        )}
        {workoutExercises.map((_, index) => {
          const exercise = watchedExercises?.[index];

          if (!exercise) return null;
          const circuitLabel = circuitLabels.get(exercise.id);
          const blockIndex = blockStarts.get(exercise.id);
          const strengthLabel = renderAddExercise && !circuitLabel && blockIndex !== undefined
            ? blocks[blockIndex].exercises.map(member => member.exercise_name).join(" and ")
            : undefined;
          if (exercise.group_type === "circuit" && !orderingError) {
            if (!circuitLabel || blockIndex === undefined) return groupedPresentation ? null : renderExercise(index);
            const block = blocks[blockIndex];
            const color = accentFor(block.id);
            const header = circuitHeader(block.id, circuitLabel, color, movementControls(blockIndex, circuitLabel, true));
            if (!groupedPresentation) return renderExercise(index, undefined, header);
            const circuit = watchedCircuits?.find(round => round.id === block.id);
            // Template editing also moves individual members. Keep its
            // existing per-exercise measurement targets.
            const blockLayout = templateEditing ? undefined : onExerciseLayout;
            return <GroupedCircuit key={`circuit:${block.id}`} id={block.id} anchorId={exercise.id}
              color={color} backgroundColor={theme.color.surface} onExerciseLayout={blockLayout}>
              {header}
              {templateEditing && circuit && <>
                <TemplateCircuitSettings circuit={circuit} label={circuitLabel} />
                <CircuitAddExerciseButton label={circuitLabel} color={color} onAdd={() => setAddingToCircuit(circuit)} />
              </>}
              {block.exercises.map((_, offset) => renderExercise(index + offset, undefined, undefined, color, !!blockLayout && offset === 0))}
            </GroupedCircuit>;
          }
          return renderExercise(index, strengthLabel && blockIndex !== undefined ? movementControls(blockIndex, strengthLabel, false) : undefined);
        })}
        {emptyCircuits.map((circuit, index) => {
          const label = `Circuit ${circuitLabels.size + index + 1}`;
          const color = accentFor(circuit.id);
          return <View key={`circuit:${circuit.id}`} testID={groupedPresentation ? `circuit-group-${circuit.id}` : undefined}
            style={groupedPresentation ? [styles.circuitGroup, {borderColor: color, backgroundColor: theme.color.surface}]
              : {borderColor: color, borderWidth: 1, borderRadius: 10, padding: 12, gap: 8}}>
            {groupedPresentation ? circuitHeader(circuit.id, label, color, undefined, true) : <View style={styles.header}>
              <Text accessibilityRole="header" style={[styles.heading, { color }]}>{label} (empty)</Text>
              {deleteButton(circuit.id, label)}
            </View>}
            <Text style={{ color: theme.color.textSecondary }}>{circuit.round_number} rounds · {circuit.rest_after_round}s rest. Add exercises or delete this circuit before saving.</Text>
            {groupedPresentation ? <CircuitAddExerciseButton label={label} color={color} onAdd={() => setEmptyCircuit(circuit)} />
              : <Pressable accessibilityRole="button" accessibilityLabel={`Add exercises to ${label}`}
              style={{ minHeight: 44, justifyContent: "center" }} onPress={() => setEmptyCircuit(circuit)}>
              <Text style={{ color: theme.color.textPrimary }}>Add exercises</Text>
            </Pressable>}
          </View>;
        })}
      </View>
    </View>
  );
}

function CircuitAddExerciseButton({label, color, onAdd}: {label: string; color: string; onAdd: () => void}) {
  const {theme} = useColorTheme();
  return <AppButton title="Add Exercise" accessibilityLabel={`Add exercises to ${label}`} onPress={onAdd}
    leadingIcon={<Ionicons name="add" size={20} color={color} accessible={false} />}
    style={{backgroundColor: theme.color.surface, borderColor: color, borderWidth: 2}}
    textStyle={{color}} />;
}

function TemplateCircuitSettings({circuit, label}: {circuit: CircuitRound; label: string}) {
  const {theme} = useColorTheme();
  const {getValues, setValue} = useFormContext<CreateWorkoutForm>();
  const update = (changes: Partial<Pick<CircuitRound, "round_number" | "rest_after_round" | "notes">>) => {
    const rounds = getValues("circuit_rounds") ?? [];
    const index = rounds.findIndex(round => round.id === circuit.id);
    if (index < 0) return;
    if (changes.round_number !== undefined) {
      const count = changes.round_number;
      (getValues("exercises") ?? []).forEach((exercise, position) => {
        if (exercise.circuit_id === circuit.id) setValue(`exercises.${position}.round_number`, count, {shouldDirty: true});
      });
    }
    setValue(`circuit_rounds.${index}`, {...rounds[index], ...changes}, {shouldDirty: true});
  };
  const text = {color: theme.color.textPrimary};
  const input = {...text, borderRadius: 8, borderWidth: 1, borderColor: theme.color.border, backgroundColor: theme.color.input, padding: 8};
  const numericField = (title: string, field: "round_number" | "rest_after_round") =>
    <View style={{flex: 1}}>
      <Text style={text}>{title}</Text>
      <TextInput accessibilityLabel={`${label} ${title}`} style={input} keyboardType="number-pad" selectTextOnFocus
        value={String(circuit[field])}
        onChangeText={value => {
          const count = Number(value);
          if (/^\d*$/.test(value) && Number.isSafeInteger(count) && (field === "rest_after_round" || count > 0)) update({[field]: count});
        }} />
    </View>;
  return <View style={{gap: 6, paddingBottom: 10}}>
    <View style={{flexDirection: "row", gap: 8}}>
      {numericField("Rounds", "round_number")}
      {numericField("Rest after round (seconds)", "rest_after_round")}
    </View>
    <Text style={text}>Circuit notes</Text>
    <TextInput accessibilityLabel={`${label} notes`} style={input} value={circuit.notes ?? ""} onChangeText={notes => update({notes})} />
  </View>;
}

const styles = StyleSheet.create({
  circuitGroup: {borderWidth: 2, borderRadius: 12, padding: 8, gap: 8},
  header: {
    flexDirection: "row",
    alignItems: "center",
  },
  heading: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    fontWeight: "700",
  },
  actions: {
    flexDirection: "row",
    flexShrink: 0,
  },
  action: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
