/** Expo build-time opt-in. Template uploads are disabled unless explicitly enabled. */
export const isWorkoutTemplateUploadEnabled = () => process.env.EXPO_PUBLIC_WORKOUT_TEMPLATE_UPLOAD === "1";

/** Downloads use the combined path and require both build-time opt-ins. */
export const isWorkoutTemplateDownloadEnabled = () => isWorkoutTemplateUploadEnabled()
  && process.env.EXPO_PUBLIC_WORKOUT_TEMPLATE_DOWNLOAD === "1";
