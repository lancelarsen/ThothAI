import { readdir, readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";

const root = process.cwd();
const excluded = new Set([".git", "node_modules", "dist", "work", "local"]);
async function markdownFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory() && !excluded.has(entry.name)) files.push(...await markdownFiles(path));
    else if (entry.isFile() && extname(path) === ".md") files.push(path);
  }
  return files;
}

function visibleLines(content: string): string[] {
  let delimiter = "";
  return content.split(/\r?\n/u).map((line) => {
    const fence = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (!delimiter) delimiter = fence;
      else if (fence[0] === delimiter[0] && fence.length >= delimiter.length) delimiter = "";
      return "";
    }
    return delimiter ? "" : line;
  });
}

function anchors(content: string): Set<string> {
  const seen = new Map<string, number>();
  const result = new Set<string>();
  for (const line of visibleLines(content)) {
    const heading = /^#{1,6}\s+(.+?)(?:\s+#+)?\s*$/u.exec(line)?.[1];
    if (!heading) continue;
    const base = heading.toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, "").replaceAll(" ", "-");
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    result.add(occurrence ? `${base}-${occurrence}` : base);
  }
  return result;
}

const files = await markdownFiles(root);
const contents = new Map(await Promise.all(files.map(async (path) => [path, await readFile(path, "utf8")] as const)));
const failures: string[] = [];
let checkedLinks = 0;
for (const [file, content] of contents) {
  const lines = visibleLines(content);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (/^#{1,6} /u.test(line) && (lines[index + 1] ?? "").trim()) failures.push(`${relative(root, file)}:${index + 1}: heading needs a blank line`);
    if (line.startsWith("|") && (lines[index - 1] ?? "").trim() && !lines[index - 1]!.startsWith("|")) failures.push(`${relative(root, file)}:${index + 1}: table needs a blank line`);
    for (const match of line.matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/gu)) {
      const raw = match[1]!;
      if (/^[a-z][a-z0-9+.-]*:/iu.test(raw)) continue;
      const target = decodeURIComponent(raw.replace(/^<|>$/gu, ""));
      const [path, anchor] = target.split("#", 2);
      const destination = path ? resolve(file, "..", path) : file;
      const offset = relative(root, destination);
      checkedLinks++;
      if (offset.startsWith("..") || isAbsolute(offset)) { failures.push(`${relative(root, file)}: reference leaves repository: ${raw}`); continue; }
      try {
        await stat(destination);
        if (anchor && extname(destination) === ".md") {
          const source = contents.get(destination) ?? await readFile(destination, "utf8");
          if (!anchors(source).has(anchor)) failures.push(`${relative(root, file)}: missing anchor: ${raw}`);
        }
      } catch { failures.push(`${relative(root, file)}: missing target: ${raw}`); }
    }
  }
}
if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Checked ${files.length} Markdown files and ${checkedLinks} local references.\n`);
}
