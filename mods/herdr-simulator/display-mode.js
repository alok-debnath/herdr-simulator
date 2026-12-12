// Low latency depends on how Herdr refreshes changed image files, which is
// not a documented API. Turn it on by itself only on Herdr versions where
// scripts/bench.sh passed; elsewhere start in Compatibility and let the person
// opt in. Add a version here after its bench run shows no blank or
// backward frames.
export const TESTED_HERDR = ["0.1.21"];

// saved: "fast" | "compatible" | null. legacy: the old boolean preference.
export function displayChoice(saved, legacy, version) {
  const pref = saved === "fast" || saved === "compatible" ? saved : legacy === true ? "compatible" : null;
  const auto = TESTED_HERDR.includes(version) ? "fast" : "compatible";
  return { mode: pref ?? auto, auto, explicit: pref !== null, version };
}

// The preference to save after a click: picking what Automatic would pick
// clears it, so a later Herdr update can change the default again.
export function toggled(choice) {
  const next = choice.mode === "fast" ? "compatible" : "fast";
  return next === choice.auto ? null : next;
}
