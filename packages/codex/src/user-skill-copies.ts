import { join } from "node:path";
import { COMMAND_REFERENCE, COMMAND_SKILL, PROJECT_ACTION_SKILLS } from "../../contracts/src/sync.js";
import { readArtifact } from "../../filesystem/src/project-files.js";
import { CANONICAL_ASSET_PATHS, ROLE_SKILL_ASSET_PATHS, loadCanonicalBundle } from "../../render/src/index.js";
import type { WritingCatalogEntry } from "./writing-baseline.js";

/** User-installed copies of our packaged procedures can coexist with project-owned
 * copies. Identify them by the selected Codex home's exact path and file bytes.
 * Never use this classification to execute code from the user skill directory. */
export async function reviewedUserCopies(catalog: readonly WritingCatalogEntry[], codexHome: string): Promise<Set<string>> {
  const copies = new Set<string>();
  const candidates = catalog.filter(item => item.scope === "user" && item.enabled
    && CANONICAL_ASSET_PATHS.includes(`skills/${item.name}/SKILL.md`)
    && item.path === join(codexHome, "skills", item.name, "SKILL.md"));
  if (!candidates.length) return copies;
  const bundle = await loadCanonicalBundle();
  for (const candidate of candidates) {
    if (catalog.filter(item => item.name === candidate.name && item.scope === "user").length !== 1) continue;
    const roleSkill=ROLE_SKILL_ASSET_PATHS.includes(`skills/${candidate.name}/SKILL.md`);
    const projectAction=PROJECT_ACTION_SKILLS.some(name=>name===candidate.name);
    const files = bundle.files.filter(file => file.path.startsWith(`skills/${candidate.name}/`)
      || roleSkill&&file.path.startsWith('skills/thoth/')
      || candidate.name===COMMAND_SKILL&&file.path===COMMAND_REFERENCE
      || projectAction&&file.path==='skills/thoth/SKILL.md');
    try {
      let matches = files.length > 0;
      for (const file of files) {
        const actual = await readArtifact(codexHome, file.path, { maxBytes: 256 * 1024 });
        if (actual?.sha256 !== file.content.sha256) { matches = false; break; }
      }
      if (matches) copies.add(candidate.path);
    } catch { /* Inaccessible or unsafe paths retain normal conflict handling. */ }
  }
  return copies;
}
