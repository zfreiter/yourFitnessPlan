import React from "react";
import {
  Pressable,
  Text,
  StyleSheet,
  ViewStyle,
  TextStyle,
  GestureResponderEvent,
} from "react-native";
import { useColorTheme } from "@/context/colorThemeContext";

type AppButtonProps = {
  title: string;
  leadingIcon?: React.ReactNode;
  accessibilityLabel?: string;
  onPress: (event: GestureResponderEvent) => void;
  style?: ViewStyle | ViewStyle[];
  textStyle?: TextStyle | TextStyle[];
  disabled?: boolean;
};

export function AppButton({
  title,
  leadingIcon,
  accessibilityLabel,
  onPress,
  style,
  textStyle,
  disabled,
}: AppButtonProps) {
  const { theme } = useColorTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.pressed,
        {
          height: theme.spacing.buttonHeight,
          backgroundColor: disabled ? theme.color.disabled
            : pressed ? theme.color.accentStrong : theme.color.accent,
          borderColor: theme.color.border,
        },
        leadingIcon != null && styles.withIcon,
        style,
      ]}
    >
      {leadingIcon}
      <Text
        style={[
          styles.buttonText,
          { color: disabled ? theme.color.textOnDisabled : theme.color.textOnAccent },
          textStyle,
        ]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 6,
  },
  pressed: {
    transform: [{ scale: 0.97 }],
  },
  withIcon: { flexDirection: "row", gap: 8 },
  buttonText: {
    fontSize: 16,
    fontWeight: "600",
  },
});
