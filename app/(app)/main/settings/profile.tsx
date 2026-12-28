import { MetricInput } from "@/components/ui/metricInput";
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
} from "react-native";
import { useColorTheme } from "@/context/colorThemeContext";
import { useLayoutEffect, useRef, useState } from "react";
import Toast from "react-native-toast-message";
import { useForm, Controller } from "react-hook-form";
import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import { useAuth } from "@/context/authContext";
import type { ProfilePatch } from "@/services/profileSync";
import type { ProfileInterface } from "@/types/interfaces/types";
import { useProfile } from "@/context/profileContext";

function formValues(profile: ProfileInterface) {
  const [first_name, ...rest] = (profile.full_name ?? "").trim().split(/\s+/);
  return {
    first_name, last_name: rest.join(" "), username: profile.username ?? "",
    age: profile.age?.toString() ?? "",
    current_height: profile.current_height?.toString() ?? "",
    current_weight: profile.current_weight?.toString() ?? "",
  };
}

type ProfileForm = ReturnType<typeof formValues>;

function changes(before: ProfileForm, data: ProfileForm) {
  const patch: ProfilePatch = {};
  const name = (values: ProfileForm) => [values.first_name.trim(), values.last_name.trim()].filter(Boolean).join(" ");
  if (name(data) !== name(before)) patch.full_name = name(data) || null;
  if (data.username.trim() !== before.username.trim()) patch.username = data.username.trim() || null;
  for (const key of ["age", "current_height", "current_weight"] as const) {
    const number = (value: string) => value.trim() ? Number(value) : null;
    if (number(data[key]) !== number(before[key])) patch[key] = number(data[key]);
  }
  return patch;
}

export default function Profile() {
  const { profile, isLoading } = useProfile();
  const { sessionKey, user } = useAuth();
  if (isLoading || !profile || profile.id !== user?.id) {
    return <Text>{isLoading ? "Loading profile…" : "Profile unavailable."}</Text>;
  }
  return <ProfileEditor key={JSON.stringify([sessionKey, profile.id])} profile={profile} />;
}

function ProfileEditor({ profile }: { profile: ProfileInterface }) {
  const { updateProfile } = useProfile();
  const { theme } = useColorTheme();
  const isCurrent = useSessionLifetime();
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const saving = useRef(false);
  const published = useRef(profile);
  const baseline = useRef(formValues(profile));
  const { control, getValues, watch, reset } = useForm<ProfileForm>({ defaultValues: baseline.current });
  const canSave = !isSaving && Object.keys(changes(baseline.current, watch())).length > 0;

  function rebase(next: ProfileInterface, previous: ProfileForm) {
    const current = getValues();
    const defaults = formValues(next);
    baseline.current = defaults;
    const merged = { ...defaults };
    for (const key of Object.keys(current) as (keyof ProfileForm)[]) {
      if (current[key] !== previous[key]) merged[key] = current[key];
    }
    reset(merged);
  }

  useLayoutEffect(() => {
    if (isSaving || published.current === profile) return;
    published.current = profile;
    rebase(profile, baseline.current);
  }, [profile, isSaving]);

  const onSubmit = async () => {
    if (saving.current || !isCurrent()) return;
    const data = getValues();
    const patch = changes(baseline.current, data);
    if (!Object.keys(patch).length) return;
    saving.current = true;
    setIsSaving(true);
    try {
      const saved = await updateProfile(patch);
      if (!isCurrent()) return;
      if (!saved) {
        Toast.show({ type: "error", text1: "Error", text2: "Failed to save. Please try again.", position: "top" });
        return;
      }
      rebase(saved, data);
      Toast.show({ type: "success", text1: "Saved", text2: "Profile updated successfully.", position: "top" });
    } catch {
      if (isCurrent()) Toast.show({ type: "error", text1: "Error", text2: "An unexpected error occurred.", position: "top" });
    } finally {
      saving.current = false;
      if (isCurrent()) setIsSaving(false);
    }
  };

  const fields = [
    {
      name: "first_name",
      label: "FIRST NAME",
      placeholder: "First name...",
      keyboard: "default",
    },
    {
      name: "last_name",
      label: "LAST NAME",
      placeholder: "Last name...",
      keyboard: "default",
    },
    {
      name: "username",
      label: "USERNAME",
      placeholder: "Username...",
      keyboard: "default",
      autoCapitalize: "none",
    },
    {
      name: "age",
      label: "AGE",
      placeholder: "Age...",
      keyboard: "number-pad",
    },
    {
      name: "current_height",
      label: "HEIGHT",
      placeholder: "Height...",
      keyboard: "decimal-pad",
    },
    {
      name: "current_weight",
      label: "WEIGHT",
      placeholder: "Weight...",
      keyboard: "decimal-pad",
    },
  ] as const;

  return (
    <View
      style={[styles.container, { backgroundColor: theme.color.background }]}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: theme.spacing.lg,
          gap: 16,
          paddingBottom: 100,
        }}
      >
        {fields.map((field) => (
          <View key={field.name} style={{ gap: theme.spacing.label }}>
            <Text
              style={[styles.fieldLabel, { color: theme.color.textSecondary }]}
            >
              {field.label}
            </Text>
            <Controller
              name={field.name}
              control={control}
              render={({ field: { onChange, onBlur, value } }) => (
                <MetricInput unit={field.name === "current_weight" ? "weight" : field.name}
                  placeholder={field.placeholder}
                  placeholderTextColor={theme.color.placeholderColor}
                  value={value?.toString() || ""}
                  keyboardType={field.keyboard as any}
                  autoCapitalize={(field as any).autoCapitalize || "sentences"}
                  onFocus={() => setFocusedField(field.name)}
                  onBlur={() => {
                    setFocusedField(null);
                    onBlur();
                  }}
                  onChangeText={onChange}
                  style={[
                    styles.input,
                    {
                      backgroundColor: theme.color.input,
                      borderColor:
                        focusedField === field.name
                          ? theme.color.accentActive
                          : theme.color.border,
                      color: theme.color.textPrimary,
                    },
                  ]}
                />
              )}
            />
          </View>
        ))}

        <TouchableOpacity
          onPress={onSubmit}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSave, busy: isSaving }}
          style={[
            styles.saveButton,
            {
              backgroundColor: canSave
                ? theme.color.accentStrong
                : theme.color.surface,
              borderColor: theme.color.border,
              opacity: canSave ? 1 : 0.5,
            },
          ]}
          disabled={!canSave}
        >
          <Text
            style={[styles.saveButtonText, { color: theme.color.textPrimary }]}
          >
            {isSaving ? "Saving..." : "Save Changes"}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  fieldLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  input: {
    borderWidth: 1,
    padding: 10,
    borderRadius: 8,
    fontSize: 15,
  },
  saveButton: {
    padding: 15,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 16,
    alignItems: "center",
  },
  saveButtonText: {
    fontWeight: "600",
    fontSize: 16,
  },
});
