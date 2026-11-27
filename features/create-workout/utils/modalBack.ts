import { Keyboard, Platform } from "react-native";

// Native Modals consume Android Back themselves; BackHandler listeners don't
// receive that event. Keep this policy at each modal's onRequestClose boundary.
export function closeModalOnBack(close: () => void) {
  if (Platform.OS === "android" && Keyboard.isVisible()) {
    Keyboard.dismiss();
    return;
  }
  close();
}
