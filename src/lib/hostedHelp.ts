import { hostedByArtium } from "./config.js";

// A hosted run prints the 0.1 help wherever the new text would not hold there. An invalid
// AZ_AXI_HOSTED fails when the command starts, so help never decides on it.
export const HOSTED = (() => { try { return hostedByArtium(); } catch { return false; } })();
export const hostedText = (main: string, current: string): string => (HOSTED ? main : current);

/** What a named write needs from the profile, for the help of every named write. */
export const WRITES_NEED = hostedText(
  "Writes need allowWrites: true in the profile and, when the profile sets a write scope, a target inside it.",
  "Writes need a profile without allowWrites: false and, when the profile sets a write scope, a target inside it.",
);
