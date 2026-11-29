import { Keyboard, Platform } from "react-native";
import { closeModalOnBack } from "../modalBack";

jest.mock("react-native", () => ({ Keyboard: { dismiss: jest.fn(), isVisible: jest.fn() }, Platform: { OS: "android" } }));
afterEach(() => { jest.clearAllMocks(); });

it.each([
  ["android", true, false],
  ["android", false, true],
  ["ios", true, true],
  ["ios", false, true],
] as const)("handles %s modal close with keyboard visible=%s", (os, visible, shouldClose) => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  jest.mocked(Keyboard.isVisible).mockReturnValue(visible);
  const close = jest.fn();
  closeModalOnBack(close);
  expect(close).toHaveBeenCalledTimes(shouldClose ? 1 : 0);
  expect(Keyboard.dismiss).toHaveBeenCalledTimes(shouldClose ? 0 : 1);
});
