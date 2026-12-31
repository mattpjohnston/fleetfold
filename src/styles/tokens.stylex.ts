import * as stylex from "@stylexjs/stylex";

export const tokens = stylex.defineVars({
  bgCanvas: "#061018",
  bgSurface: "#0b1824",
  bgPanel: "#08141e",
  textPrimary: "#eef5fa",
  textMuted: "#9db3c6",
  borderSubtle: "#1b2f42",
  borderStrong: "#4e6d87",
  accentSea: "#38bdf8",
  accentPort: "#ff5c72",
  accentStbd: "#10d491",
  accentAmber: "#f5a623",
  accentInk: "#041018",
});

export const lightTheme = stylex.createTheme(tokens, {
  bgCanvas: "#f4f6f8",
  bgSurface: "#ffffff",
  bgPanel: "#eef2f6",
  textPrimary: "#0b1622",
  textMuted: "#47596b",
  borderSubtle: "#d4dde6",
  borderStrong: "#647a8e",
  accentSea: "#0369a1",
  accentPort: "#be123c",
  accentStbd: "#047857",
  accentAmber: "#b45309",
  accentInk: "#ffffff",
});
