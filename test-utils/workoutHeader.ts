import type { ReactElement } from "react";

type HeaderOptions = { headerRight?: () => ReactElement<any> };
let options: HeaderOptions = {};
export const mockHeaderNavigation = {
  setOptions(next: HeaderOptions) { options = { ...options, ...next }; },
};

export function headerSave() {
  if (!options.headerRight) throw new Error("Missing workout header action");
  return options.headerRight();
}
