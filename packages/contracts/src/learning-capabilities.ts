import { digestRecord } from "./reconciliation.js";

/** Fixed protocol metadata, never project or proposal payload. */
export const CORE_PROPOSAL_CAPABILITY_KEY = "capability.core-proposals-v1";
export const CORE_PROPOSAL_CAPABILITY = Object.freeze({
  schemaVersion: 1,
  recordType: "learning-copy-capability",
  capability: "core-proposals-v1",
  removalReview: 2,
  removalItem: 2,
});
export const CORE_PROPOSAL_CAPABILITY_DIGEST = digestRecord(CORE_PROPOSAL_CAPABILITY);
export interface LearningCapability {key: string; digest: string}
export function learningCapabilitiesDigest(capabilities: readonly LearningCapability[]): string {
  return digestRecord({domain: "thoth-learning-copy-capabilities-v1", capabilities});
}
