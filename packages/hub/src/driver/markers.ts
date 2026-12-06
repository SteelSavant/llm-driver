/**
 * Every marker regex from docs/llm-driver/skill-contract.md, flag `m`.
 * Markers must start a line, so callers match them one line at a time.
 */
export const SKILL_MARKERS = {
  // From the doc's `markers` block.
  TRACK_COMPLETE: /^TRACK: COMPLETE ([0-9]+[a-z]?)$/m,
  TRACK_NONE: /^TRACK: NONE$/m,
  TRACK_PREFLIGHT: /^TRACK: PREFLIGHT (dirty_tree|gate_failed|graph_invalid)(?: (.+))?$/m,
  FOLLOW_UPS: /^FOLLOW-UPS:(?: (none))?$/m,
  FOLLOW_UP_ITEM: /^- (.+)$/m,
  TRACK_MERGED: /^TRACK: MERGED ([0-9]+[a-z]?) ([0-9a-f]{40})$/m,
  TRACK_MERGE_FAILED: /^TRACK: MERGE_FAILED ([0-9]+[a-z]?) (conflict|gate_failed)(?: (.+))?$/m,
  // From the doc's "Existing markers" table.
  STATUS_BLOCKED: /^STATUS: BLOCKED\b/m,
  MISSING_PREREQUISITE: /^MISSING PREREQUISITE\b/m,
} as const;

export type SkillMarkerName = keyof typeof SKILL_MARKERS;
