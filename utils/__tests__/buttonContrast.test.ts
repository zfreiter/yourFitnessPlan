import { tokens } from "../colorTheme";

function luminance(hex: string) {
  const values = hex.slice(1).match(/../g)!.map(value => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
}
function contrast(a: string, b: string) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

describe.each(["light", "dark"] as const)("%s button contrast", mode => {
  const colors = tokens[mode];
  it.each([
    ["primary", colors.textOnAccent, colors.accent],
    ["strong primary", colors.textOnAccent, colors.accentStrong],
    ["destructive", colors.textOnDanger, colors.danger],
    ["disabled", colors.textOnDisabled, colors.disabled],
    ["secondary", colors.textPrimary, colors.surface],
    ["secondary input", colors.textPrimary, colors.input],
    ["destructive text", colors.textDanger, colors.surface],
    ["pressed destructive text", colors.textDanger, colors.surface2],
  ])("keeps %s labels at least 4.5:1 against their background", (_, foreground, background) => {
    expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
  });
});
