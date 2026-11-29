import { createHash } from "node:crypto";
import { constants as bufferConstants } from "node:buffer";
import { constants as fsConstants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { validateProjectRelativePath } from "../../contracts/src/index.js";

export const DEFAULT_MAX_ARTIFACT_BYTES = 1024 * 1024;

export class ArtifactError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ArtifactError";
  }
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function ioError(error: unknown, operation: string, path: string): ArtifactError {
  if (error instanceof ArtifactError) return error;
  const code = errno(error);
  // Preserve the public error code while identifying the actual failed read.
  const permission = ["EACCES", "EPERM", "ERR_ACCESS_DENIED"].includes(code ?? "")
    ? " The current process needs permission to read this path and traverse its parent directories."
    : "";
  return new ArtifactError("io-error", `Could not ${operation} at ${JSON.stringify(path)}${code ? ` (${code})` : ""}.${permission}`, { cause: error });
}

/** Resolve the explicitly selected root once, including an intentional root alias. */
export async function canonicalProjectRoot(input: string): Promise<string> {
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) {
    throw new ArtifactError("invalid-root", "The project root must be a nonempty directory path.");
  }
  try {
    const root = await realpath(resolve(input));
    if (!(await lstat(root)).isDirectory()) {
      throw new ArtifactError("not-directory", "The project path must be a directory.");
    }
    return root;
  } catch (error) {
    if (errno(error) === "ENOENT") throw new ArtifactError("missing-root", "The project root does not exist.", { cause: error });
    throw ioError(error, "resolve the project root", resolve(input));
  }
}

async function checkRoot(root: string): Promise<void> {
  if (typeof root !== "string" || !isAbsolute(root) || resolve(root) !== root) {
    throw new ArtifactError("noncanonical-root", "Use the absolute root returned by canonicalProjectRoot.");
  }
  if (await canonicalProjectRoot(root) !== root) {
    throw new ArtifactError("noncanonical-root", "The project root is no longer its canonical path.");
  }
}

function assertContained(root: string, target: string): void {
  const distance = relative(root, target);
  if (isAbsolute(distance) || distance === ".." || distance.startsWith(`..${sep}`)) {
    throw new ArtifactError("outside-project", "The artifact resolves outside the project.");
  }
}

function regularFile(metadata: BigIntStats): void {
  if (!metadata.isFile()) throw new ArtifactError("not-file", "The artifact is not a regular file.");
  // Reject aliases even during reads so later write-eligible resolution uses the same rule.
  if (metadata.nlink !== 1n) throw new ArtifactError("hardlink-not-allowed", "Multiply linked artifact files are not supported.");
}

interface CheckedArtifact { absolutePath: string; metadata: BigIntStats | null }

async function checkedArtifact(root: string, path: string, allowMissingLeaf: boolean): Promise<CheckedArtifact> {
  if (!validateProjectRelativePath(path).valid) {
    throw new ArtifactError("invalid-path", "Expected a normalized project-relative path.");
  }
  await checkRoot(root);
  const segments = path.split("/");
  let parent = root;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    const isLeaf = index === segments.length - 1;
    let names: string[];
    try { names = await readdir(parent); }
    catch (error) { throw ioError(error, "enumerate the artifact parent", parent); }
    const aliases = names.filter((name) => name.toLowerCase() === segment.toLowerCase());
    if (aliases.length > 1 || (aliases.length === 1 && aliases[0] !== segment)) {
      throw new ArtifactError("case-alias", "Artifact paths must match one unambiguous on-disk spelling.");
    }
    const candidate = join(parent, segment);
    assertContained(root, candidate);
    if (!names.includes(segment)) {
      // Some filesystems also resolve aliases not captured by Unicode casefolding,
      // such as Windows short names. Such a lookup must not count as an absent leaf.
      try {
        await lstat(candidate);
        throw new ArtifactError("path-alias", "The artifact lookup does not match its on-disk name.");
      } catch (error) {
        if (errno(error) !== "ENOENT") throw ioError(error, "check the absent artifact path", candidate);
      }
      if (isLeaf && allowMissingLeaf) return { absolutePath: candidate, metadata: null };
      throw new ArtifactError(isLeaf ? "missing-file" : "missing-parent", isLeaf ? "The artifact does not exist." : "An artifact parent directory does not exist.");
    }
    let metadata: BigIntStats;
    let actual: string;
    try {
      metadata = await lstat(candidate, { bigint: true });
      if (metadata.isSymbolicLink()) {
        throw new ArtifactError("link-not-allowed", "Artifact paths cannot traverse symbolic links or junctions.");
      }
      if (isLeaf) regularFile(metadata);
      else if (!metadata.isDirectory()) throw new ArtifactError("not-directory", "An artifact parent is not a directory.");
      actual = await realpath(candidate);
    } catch (error) {
      if (errno(error) === "ENOENT") throw new ArtifactError("artifact-changed", "The artifact path changed during resolution.", { cause: error });
      throw ioError(error, "inspect the artifact path", candidate);
    }
    assertContained(root, actual);
    if (actual !== candidate) throw new ArtifactError("path-alias", "The artifact has a noncanonical on-disk path.");
    if (isLeaf) return { absolutePath: actual, metadata };
    parent = actual;
  }
  throw new ArtifactError("invalid-path", "Expected a project-relative file path.");
}

/**
 * Resolve a regular, singly linked file, or an absent leaf under verified parents.
 * This is a pathname inspection, not a write lease. A hostile concurrent directory
 * replacement can race these checks; writers must not treat the returned string
 * as proof of atomic containment or permission to overwrite later changes.
 */
export async function resolveArtifactPath(root: string, path: string, options: { allowMissingLeaf?: boolean } = {}): Promise<string> {
  return (await checkedArtifact(root, path, options.allowMissingLeaf ?? false)).absolutePath;
}

function sameSnapshot(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs && left.nlink === right.nlink;
}

export interface ArtifactContents {
  path: string;
  bytes: Buffer;
  sha256: string;
  sizeBytes: number;
}

/** Read bounded bytes without writing; absent paths are distinct from unsafe paths. */
export async function readArtifact(root: string, path: string, options: { maxBytes?: number } = {}): Promise<ArtifactContents | null> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes >= bufferConstants.MAX_LENGTH) {
    throw new ArtifactError("invalid-limit", "The read limit must be a nonnegative safe integer below the buffer limit.");
  }
  let checked: CheckedArtifact;
  try { checked = await checkedArtifact(root, path, false); }
  catch (error) {
    if (error instanceof ArtifactError && ["missing-file", "missing-parent"].includes(error.code)) return null;
    throw error;
  }
  // O_NOFOLLOW limits leaf replacement on POSIX. It does not pin parent directories.
  const flags = fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  let handle;
  try { handle = await open(checked.absolutePath, flags); }
  catch (error) { throw ioError(error, "open the artifact", checked.absolutePath); }
  try {
    const before = await handle.stat({ bigint: true });
    regularFile(before);
    if (!checked.metadata || !sameSnapshot(checked.metadata, before)) {
      throw new ArtifactError("artifact-changed", "The artifact changed before it could be read.");
    }
    const tooLarge = () => new ArtifactError("too-large", `The file exceeds the ${maxBytes === DEFAULT_MAX_ARTIFACT_BYTES ? "1 MiB inspection" : `${maxBytes}-byte read`} limit.`);
    if (before.size > BigInt(maxBytes)) throw tooLarge();
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= maxBytes) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) throw tooLarge();
      chunks.push(chunk.subarray(0, bytesRead));
    }
    const after = await handle.stat({ bigint: true });
    const rechecked = await checkedArtifact(root, path, false);
    if (!sameSnapshot(before, after) || !rechecked.metadata || !sameSnapshot(after, rechecked.metadata) || BigInt(total) !== after.size) {
      throw new ArtifactError("artifact-changed", "The artifact changed while it was being read.");
    }
    const bytes = Buffer.concat(chunks, total);
    return { path, bytes, sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: total };
  } catch (error) {
    throw ioError(error, "read the artifact", checked.absolutePath);
  } finally {
    await handle.close();
  }
}
