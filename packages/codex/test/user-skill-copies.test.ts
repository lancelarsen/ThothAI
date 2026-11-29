import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { reviewedUserCopies } from "../src/user-skill-copies.js";

test("only the enabled Codex-home copy with matching packaged resources can coexist", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "thoth-mirror-")));
  try {
    const root = join(home, "skills", "thoth-review");
    await mkdir(root, { recursive: true });
    await cp(resolve("skills/thoth-review"), root, { recursive: true });
    const entry = { name: "thoth-review", enabled: true, scope: "user", path: join(root, "SKILL.md") };
    assert.deepEqual([...await reviewedUserCopies([entry], home)], [entry.path]);
    assert.equal((await reviewedUserCopies([{ ...entry, enabled: false }],home)).size,0);
    assert.equal((await reviewedUserCopies([entry,{ ...entry, path:join(home,"other","SKILL.md") }],home)).size,0);
    await writeFile(join(root,"references","review-modes.md"),"Changed instructions");
    assert.equal((await reviewedUserCopies([entry],home)).size,0);
  } finally { await rm(home, { recursive:true, force:true }); }
});
