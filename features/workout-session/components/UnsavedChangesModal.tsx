import { useRef } from "react";
import { AccessibilityInfo, ActivityIndicator, findNodeHandle, Modal, Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useColorTheme } from "@/context/colorThemeContext";

export interface UnsavedChangesModalProps {
  visible: boolean;
  busy: "save" | "discard" | null;
  onSave: () => void;
  onContinueEditing: () => void;
  onDiscard: () => void;
}

export function UnsavedChangesModal({ visible, busy, onSave, onContinueEditing, onDiscard }: UnsavedChangesModalProps) {
  const { theme } = useColorTheme();
  const heading = useRef<Text>(null);
  const dismiss = () => { if (!busy) onContinueEditing(); };
  if (!visible) return null;

  const actions = [
    { label: "Save Changes", choice: "save", handler: onSave, color: theme.color.textOnAccent, backgroundColor: theme.color.accent },
    { label: "Continue Editing", choice: "continue", handler: onContinueEditing, color: theme.color.textPrimary, backgroundColor: theme.color.surface },
    { label: "Discard Changes", choice: "discard", handler: onDiscard, color: theme.color.textDanger, backgroundColor: theme.color.surface },
  ];

  return (
    <Modal transparent animationType="fade" presentationStyle="overFullScreen" visible onRequestClose={dismiss}
      onShow={() => {
        const target = findNodeHandle(heading.current);
        if (target != null) AccessibilityInfo.setAccessibilityFocus(target);
      }}>
      <SafeAreaView edges={["top", "bottom", "left", "right"]} style={styles.overlay}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <Pressable testID="unsaved-changes-backdrop" accessible={false} style={styles.backdrop} onPress={dismiss}>
            <Pressable testID="unsaved-changes-dialog" accessible={false} accessibilityViewIsModal
              onAccessibilityEscape={dismiss} onPress={event => event.stopPropagation()}
              style={[styles.dialog, { backgroundColor: theme.color.surface, borderColor: theme.color.border, padding: theme.spacing.xl, gap: theme.spacing.lg }]}>
              <Text ref={heading} accessibilityRole="header" style={{ textAlign: "center", fontSize: 22, fontFamily: theme.fonts.heading, color: theme.color.textPrimary }}>Unsaved Changes</Text>
              <Text style={{ textAlign: "center", fontSize: 16, lineHeight: 24, fontFamily: theme.fonts.body, color: theme.color.textPrimary }}>
                You have unsaved changes to this workout. Would you like to save before leaving?
              </Text>
              {actions.map(action => (
                <Pressable key={action.choice} accessibilityRole="button" accessibilityLabel={action.label}
                  accessibilityState={{ disabled: !!busy, busy: busy === action.choice }} disabled={!!busy}
                  onPress={event => { event.stopPropagation(); if (!busy) action.handler(); }}
                  style={({ pressed }) => [styles.action, {
                    minHeight: theme.spacing.buttonHeight,
                    backgroundColor: busy && action.choice === "save" ? theme.color.disabled : action.backgroundColor,
                    borderWidth: action.choice === "continue" ? 1 : 0,
                    borderColor: theme.color.textSecondary,
                    opacity: pressed ? 0.7 : 1,
                  }]}>
                  {busy === action.choice && <ActivityIndicator accessible={false} color={theme.color.textOnDisabled} />}
                  <Text style={{ textAlign: "center", fontSize: 16, fontFamily: theme.fonts.headerBody, color: busy ? (action.choice === "save" ? theme.color.textOnDisabled : theme.color.textSecondary) : action.color }}>{action.label}</Text>
                </Pressable>
              ))}
              {busy && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ textAlign: "center", color: theme.color.textPrimary }}>
                {busy === "save" ? "Saving changes..." : "Discarding changes..."}
              </Text>}
            </Pressable>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)" },
  scrollContent: { flexGrow: 1 },
  backdrop: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 16 },
  dialog: { width: "100%", maxWidth: 420, borderWidth: 1, borderRadius: 16 },
  action: { width: "100%", borderRadius: 8, paddingVertical: 12, paddingHorizontal: 16, justifyContent: "center", alignItems: "center", gap: 8 },
});
