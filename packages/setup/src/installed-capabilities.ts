import { validateInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { parseHelperPin, type HelperPinV1 } from "../../contracts/src/helper-pin.js";
import { assertDefaultInputBounds, DEFAULT_CAPABILITY_IDS, DEFAULT_PROCEDURES, parsePortableDefaultBaselineConfiguration, type DefaultCapabilityId, type PortableDefaultSelection } from "../../contracts/src/default-baseline.js";
import { parsePortableBaselineSelection, type WritingResource } from "../../contracts/src/baseline.js";
import { canonicalJson, digestRecord, MAX_PREVIEW_ARTIFACTS, type FileContent } from "../../contracts/src/reconciliation.js";
import { validateProjectRelativePath } from "../../contracts/src/index.js";
import { parseDelegatedCoordinationPolicy } from "../../contracts/src/setup-workflow.js";

export interface InstalledCapabilityChoice {
  capabilityId: DefaultCapabilityId;
  selection: Exclude<PortableDefaultSelection, { kind: "existing" }>
    | (Omit<Extract<PortableDefaultSelection, { kind: "existing" }>, "sourceDigest"> & { sourceDigest: string | null })
    | { kind: "legacy-writing-procedure"; procedureId: "thoth.humanize"; sourceDigest: string; resources: WritingResource[] } | null;
}
export interface InstalledCapabilityConfiguration {
  manifestVersion: 4 | 5 | 6 | 7;
  configurationDigest: string;
  pin: HelperPinV1;
  choices: InstalledCapabilityChoice[];
}
function check(condition: unknown): asserts condition { if (!condition) throw new TypeError("Invalid private capability configuration."); }
export class UnsupportedCapabilityConfiguration extends TypeError {
  constructor() { super("Unsupported private capability configuration."); }
}
function requireSupportedSignatures(baseline: unknown): void {
  if (!baseline || typeof baseline !== "object" || !Array.isArray((baseline as { capabilities?: unknown }).capabilities)) return;
  for (const item of (baseline as { capabilities: unknown[] }).capabilities) {
    if (!item || typeof item !== "object") continue;
    const row = item as { capabilityId?: unknown; selection?: unknown }, selection = row.selection;
    if (!selection || typeof selection !== "object") continue;
    const selected = selection as { kind?: unknown; procedureId?: unknown; resources?: unknown };
    if (selected.kind !== "procedure" || typeof selected.procedureId !== "string") continue;
    const definition = DEFAULT_PROCEDURES.find(value => value.procedureId === selected.procedureId);
    if (!definition) throw new UnsupportedCapabilityConfiguration();
    if (row.capabilityId !== definition.capabilityId || !Array.isArray(selected.resources)) continue;
    const paths = selected.resources.map(resource => resource && typeof resource === "object" ? (resource as { path?: unknown }).path : null);
    if (paths.every(path => typeof path === "string" && validateProjectRelativePath(path).valid) && new Set(paths).size === paths.length && canonicalJson([...paths].sort()) !== canonicalJson([...definition.requiredPaths].sort())) throw new UnsupportedCapabilityConfiguration();
  }
}
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value) && canonicalJson(Object.keys(value).sort()) === canonicalJson([...keys].sort()));
}
function decode(content: FileContent): unknown {
  const bytes = Buffer.from(content.contentBase64, "base64"); check(bytes.length <= 1024 * 1024);
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  assertDefaultInputBounds(value, 1024 * 1024); return value;
}
function privateControl(installation: InstallationState, path: string): FileContent {
  const owned = installation.artifacts.find(artifact => artifact.path.toLowerCase() === path);
  check(owned?.path === path && owned.ownership === "managed" && owned.baseline !== null && !owned.routing);
  return owned.baseline;
}
/** Pure private-state interpretation. It does not read live controls, infer paths, or propose a new review. */
export function readInstalledCapabilityConfiguration(input: InstallationState): InstalledCapabilityConfiguration {
  try {
    assertDefaultInputBounds(input, 16 * 1024 * 1024);
    const checked = validateInstallationState(input); check(checked.valid); const installation = checked.value;
    const pin = parseHelperPin(decode(privateControl(installation, ".thoth/helper-pin.json")));
    const manifest = decode(privateControl(installation, ".thoth/render-manifest.json"));
    check(manifest && typeof manifest === "object" && !Array.isArray(manifest));
    const m = manifest as Record<string, unknown>;
    if (typeof m.schemaVersion === "number" && ![4, 5, 6, 7].includes(m.schemaVersion)) throw new UnsupportedCapabilityConfiguration();
    check(m.schemaVersion === 4 || m.schemaVersion === 5 || m.schemaVersion === 6 || m.schemaVersion === 7);
    exact(m, ["schemaVersion", "recordType", "projectId", "projectRoot", "package", "host", "authorities", "roles", "bindings", "workflows", ...(m.schemaVersion === 4 ? [] : ["baseline"]), ...(m.schemaVersion === 7 ? ["coordination"] : []), "learning", "artifacts", "routing", "manifestPath", "helperBinding", "hostActivation", "capture", "applied", "configurationDigest"]);
    if (m.schemaVersion === 7) parseDelegatedCoordinationPolicy(m.coordination);
    const { configurationDigest, ...configuration } = m;
    check(m.recordType === "codex-render-manifest" && m.projectId === installation.projectId && m.projectRoot === installation.canonicalProjectRoot && m.manifestPath === ".thoth/render-manifest.json");
    check(configurationDigest === digestRecord(configuration) && m.applied === false && m.hostActivation === "not-run" && m.capture === "not-configured");
    check(pin.package.version === installation.installedVersion);
    check(digestRecord(m.package) === digestRecord({ name: pin.package.name, version: pin.package.version, bundleDigest: pin.canonicalBundleDigest }));
    check(digestRecord(m.helperBinding) === digestRecord({ status: "proposed", path: ".thoth/helper-pin.json", pinDigest: pin.digest }));
    for (const key of ["authorities", "roles", "bindings", "workflows", "artifacts"]) check(Array.isArray(m[key]) && m[key].length <= (key === "artifacts" ? MAX_PREVIEW_ARTIFACTS : 100));
    const paths = new Set<string>();
    for (const artifact of m.artifacts as unknown[]) {
      exact(artifact, ["path", "ownership", "kind", "source", "sha256"]);
      check(typeof artifact.path === "string" && validateProjectRelativePath(artifact.path).valid && !paths.has(artifact.path.toLowerCase())); paths.add(artifact.path.toLowerCase());
      check(artifact.ownership === "managed" || artifact.ownership === "project");
      check(typeof artifact.sha256 === "string" && /^[a-f0-9]{64}$/u.test(artifact.sha256) && artifact.sha256.length === 64);
    }
    let choices: InstalledCapabilityChoice[] = DEFAULT_CAPABILITY_IDS.map(capabilityId => ({ capabilityId, selection: null }));
    if (m.schemaVersion === 6 || m.schemaVersion === 7) { requireSupportedSignatures(m.baseline); choices = parsePortableDefaultBaselineConfiguration(m.baseline).capabilities; }
    if (m.schemaVersion === 5) {
      exact(m.baseline, ["schemaVersion", "capabilityId", "profile", "selection"]);
      check(m.baseline.schemaVersion === 1 && m.baseline.capabilityId === "writing.humanized" && digestRecord(m.baseline.profile) === digestRecord({ schemaVersion: 1, profile: "thoth-defaults", revision: 1 }));
      const writing = parsePortableBaselineSelection(m.baseline.selection);
      if (writing.kind === "existing") {
        // V5 had no full-profile sourceDigest. Its stored fields remain the evidence boundary.
        choices[0] = { capabilityId: "writing.humanized", selection: { ...writing, sourceDigest: null } };
      } else {
        const resources = ["skills/thoth-humanize/SKILL.md", "skills/thoth-humanize/LICENSE.txt"].map(path => {
          const resource = (m.artifacts as Record<string, unknown>[]).find(artifact => artifact.source === path && artifact.path === `.agents/${path}` && artifact.ownership === "managed");
          check(resource && typeof resource.sha256 === "string"); return { path, sha256: resource.sha256 };
        });
        check(writing.sourceDigest === digestRecord([...resources].sort((a, b) => a.path.localeCompare(b.path))));
        choices[0] = { capabilityId: "writing.humanized", selection: { kind: "legacy-writing-procedure", procedureId: "thoth.humanize", sourceDigest: writing.sourceDigest, resources } };
      }
    }
    for (const choice of choices) if (choice.selection && choice.selection.kind !== "existing") {
      for (const resource of choice.selection.resources) {
        const row = (m.artifacts as Record<string, unknown>[]).find(artifact => artifact.path === `.agents/${resource.path}`);
        check(row?.ownership === "managed" && row.source === resource.path && row.sha256 === resource.sha256 && row.kind === "skill");
      }
    }
    return { manifestVersion: m.schemaVersion, configurationDigest: configurationDigest as string, pin, choices };
  } catch (error) { if (error instanceof UnsupportedCapabilityConfiguration) throw error; throw new TypeError("Invalid private capability configuration."); }
}
