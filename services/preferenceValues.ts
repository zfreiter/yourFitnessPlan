import type { UserPreferences, UserPreferencesUpdate } from "@/types/interfaces/types";

type Choices = Omit<UserPreferences, "user_id" | "created_at" | "updated_at">;
export const preferenceDefaults: Readonly<Choices> = Object.freeze({
  theme: "light",
  unit_system: "us",
  set_progression_style: "straight",
  rm_formula: "epley",
  weight_rounding: "5",
  default_workout_visibility: "private",
  allow_friend_requests: false,
  who_can_send_workouts: "everyone",
  allow_analytics: false,
  notifications_enabled: false,
  email_product_updates: false,
  email_tips: false,
});

type Field = keyof Choices;
export const preferenceFields = Object.keys(preferenceDefaults) as Field[];
const options: { [K in Field]: readonly Choices[K][] } = {
  theme: ["light", "dark"],
  unit_system: ["us", "metric"],
  set_progression_style: ["straight", "ramp", "custom"],
  rm_formula: ["epley", "brzycki", "lombardi"],
  weight_rounding: ["2.5", "5", "10", "none"],
  default_workout_visibility: ["private", "shareable"],
  who_can_send_workouts: ["everyone", "friends", "none"],
  allow_friend_requests: [false, true],
  allow_analytics: [false, true],
  notifications_enabled: [false, true],
  email_product_updates: [false, true],
  email_tips: [false, true],
};

function assign<K extends Field>(target: Partial<Choices>, key: K, value: unknown) {
  for (const valid of options[key]) {
    if (valid === value) {
      target[key] = valid;
      return;
    }
  }
  throw new Error("Unsupported preference value for " + key);
}

export function preferencePatch(owner: string, input: UserPreferencesUpdate) {
  if (!owner || input.user_id !== owner) throw new Error("Preference owner mismatch");
  const patch: Partial<Choices> = {};
  for (const key of Object.keys(input)) {
    if (key !== "user_id" && !Object.prototype.hasOwnProperty.call(preferenceDefaults, key)) {
      throw new Error("Unsupported preference field");
    }
  }
  for (const key of preferenceFields) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) {
      assign(patch, key, input[key]);
    }
  }
  return patch;
}

export function normalizePreferences(owner: string, row: Record<string, unknown>): UserPreferences {
  if (!owner || row.user_id !== owner) throw new Error("Preference owner mismatch");
  const choices = { ...preferenceDefaults };
  for (const key of preferenceFields) {
    let value = row[key];
    if (value == null) continue;
    if (typeof preferenceDefaults[key] === "boolean" && (value === 0 || value === 1)) {
      value = value === 1;
    }
    assign(choices, key, value);
  }
  const created = row.created_at ?? row.updated_at ?? new Date().toISOString();
  const updated = row.updated_at ?? created;
  if (typeof created !== "string" || typeof updated !== "string") {
    throw new Error("Invalid preference timestamps");
  }
  return { user_id: owner, ...choices, created_at: created, updated_at: updated };
}

export function sqliteValue(value: string | boolean) {
  return typeof value === "boolean" ? Number(value) : value;
}
