import { useLayoutEffect, useRef } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { useColorTheme } from "@/context/colorThemeContext";
import { uiPressEvents } from "@/utils/uiDiagnostics";

export function useWorkoutHeaderSave(
  onSave: () => Promise<unknown>,
  disabled: boolean,
  busy: boolean,
  creating = false,
) {
  const navigation = useNavigation();
  const { theme: { color } } = useColorTheme();
  // Keep form callbacks current without resetting navigation options on every edit.
  const latest = useRef(onSave);
  useLayoutEffect(() => { latest.current = onSave; }, [onSave]);

  const backgroundColor = disabled ? color.disabled : color.accent;
  const foreground = disabled ? color.textOnDisabled : color.textOnAccent;
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <Pressable
          {...(creating ? uiPressEvents("create-workout") : {})}
          accessibilityRole="button"
          accessibilityLabel="Save workout"
          accessibilityState={{ disabled, busy }}
          disabled={disabled}
          onPress={() => disabled ? undefined : latest.current()}
          style={({ pressed }) => ({
            opacity: pressed ? 0.8 : 1, height: 44, justifyContent: "center",
          })}
        >
          <View style={{
            backgroundColor, borderRadius: 8, minWidth: 64, height: 36,
            paddingHorizontal: 12, justifyContent: "center", alignItems: "center",
          }}>
            {busy ? <ActivityIndicator color={foreground} /> :
              <Text numberOfLines={1} style={{ color: foreground, fontWeight: "600" }}>Save</Text>}
          </View>
        </Pressable>
      ),
    });
  }, [navigation, disabled, busy, creating, backgroundColor, foreground]);

  useLayoutEffect(() => () => navigation.setOptions({ headerRight: undefined }), [navigation]);
}
