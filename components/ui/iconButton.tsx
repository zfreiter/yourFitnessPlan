import { Pressable, StyleSheet, View, ViewStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useColorTheme } from "@/context/colorThemeContext";

export function IconButton({
  icon,
  onPress,
  style,
  size = 24,
  color,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  style?: ViewStyle | ViewStyle[];
  size?: number;
  color?: string;
}) {
  const { theme } = useColorTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, style]}
    >
      <Ionicons name={icon} size={size} color={color ?? theme.color.textPrimary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {},
  pressed: {
    opacity: 0.7,
    transform: [{ scale: 0.95 }],
  },
  buttonText: {
    fontSize: 16,
    fontWeight: "600",
  },
});
