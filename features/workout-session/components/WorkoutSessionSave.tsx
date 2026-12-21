import { Text } from "react-native";
import { useColorTheme } from "@/context/colorThemeContext";
import { useFormContext, useWatch } from "react-hook-form";
import { Workout } from "@/types/interfaces/types";
import { emptyCircuitMessages } from "@/utils/circuitValidation";
import { useWorkoutSession } from "@/context/WorkoutSessionContext";
import { useWorkoutHeaderSave } from "@/hooks/useWorkoutHeaderSave";

export default function WorkoutSessionSave() {
  const { theme } = useColorTheme();
  const { saveWorkout, isUpdateNeeded, isSaving, saveError } = useWorkoutSession();
  const { control } = useFormContext<Workout>();
  const [exercises, circuits] = useWatch({ control, name: ["exercises", "circuit_rounds"] });
  const messages = emptyCircuitMessages(exercises, circuits);
  const disabled = !isUpdateNeeded || isSaving || messages.length > 0;

  useWorkoutHeaderSave(async () => {
    const result = await saveWorkout();
    if (!result.success) console.error("Save failed", saveError);
  }, disabled, isSaving);

  return <>{messages.map(message => (
    <Text key={message} accessibilityRole="alert" accessibilityLiveRegion="polite"
      style={{ color: theme.color.danger, backgroundColor: theme.color.surface, padding: 8, borderRadius: 8 }}>
      {message}
    </Text>
  ))}</>;
}
