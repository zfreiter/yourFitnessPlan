import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useColorTheme } from "@/context/colorThemeContext";

export type SetType = "Working" | "Warmup" | "Max";
export function nextSetType(isWarmup = 0, isMax = 0): SetType {
  return isWarmup ? "Max" : isMax ? "Working" : "Warmup";
}

export function SetTypeCycleButton({ type, setNumber, onPress, compact = false, workingLabel = "S" }: {
  type: SetType;
  setNumber: number;
  onPress: () => void;
  compact?: boolean;
  workingLabel?: string | number;
}) {
  const { theme } = useColorTheme();
  const color = compact ? theme.color.textPrimary : theme.color.textOnAccent;
  return (
    <Pressable testID="set-type-cycle" onPress={onPress} hitSlop={8}
      accessibilityRole="button" accessibilityLabel={`Set ${setNumber} type: ${type}`}
      accessibilityHint="Tap to cycle Working, Warmup, Max, then Working"
      style={({ pressed }) => [styles.button, compact ? styles.compact : styles.full, {
        borderColor: theme.color.border,
        backgroundColor: compact ? theme.color.input : theme.color.accent,
        opacity: pressed ? 0.8 : 1,
      }]}>
      <View style={styles.label}>
        <Text style={{ color, fontSize: compact ? 15 : 11, fontWeight: "700" }}>
          {type === "Working" ? workingLabel : type === "Warmup" ? "W" : "M"}
        </Text>
        {!compact && <Text style={{ color, fontSize: 10 }}>{type}</Text>}
      </View>
      {!compact && <Ionicons name="repeat" size={14} color={color} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 6 },
  full: { flex: 1, paddingVertical: 8, gap: 6 },
  compact: { paddingVertical: 4, paddingHorizontal: 6, gap: 2 },
  label: { alignItems: "center", gap: 2 },
});
