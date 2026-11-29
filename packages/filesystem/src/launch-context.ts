import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { canonicalProjectRoot, readArtifact } from './project-files.js';

export interface NativeLaunchContext { readonly executable: string; readonly sha256: string }
export interface NativeCodexContext extends NativeLaunchContext {
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly architecture: string;
}
let selected: Readonly<NativeLaunchContext> | null = null;
let consumed = false;
let engine: 'powershell' | 'python' | null = null;
let selectedGit: Readonly<NativeLaunchContext> | null = null;
let selectedCodex: Readonly<NativeCodexContext> | null = null;
export function nativeGitContext(): Readonly<NativeLaunchContext> | null { return selectedGit; }
export function nativeLaunchContext(): Readonly<NativeLaunchContext> | null { return selected; }
export function nativeEngine(): 'powershell' | 'python' | null { return engine; }
export function nativeCodexContext(): Readonly<NativeCodexContext> | null { return selectedCodex; }

export async function verifyNativeExecutable(context: NativeLaunchContext, maxBytes = 192 * 1024 * 1024): Promise<void> {
  if (!['win32', 'darwin', 'linux'].includes(process.platform) || !isAbsolute(context.executable)
    || resolve(context.executable) !== context.executable || !/^[a-f0-9]{64}$/.test(context.sha256)
    || (process.platform === 'win32' && !/^([A-Za-z]:[\\/])/.test(context.executable))) {
    throw new Error('Invalid explicit native launch context.');
  }
  const root = await canonicalProjectRoot(dirname(context.executable));
  if (root !== dirname(context.executable)) throw new Error('Native executable path is not canonical.');
  const file = await readArtifact(root, basename(context.executable), { maxBytes });
  if (!file || file.sha256 !== context.sha256) throw new Error('Explicit native executable identity differs.');
  if (process.platform !== 'win32') await access(context.executable, constants.X_OK);
}

/** Consume operator-selected tool identities once, before the ordinary command. */
export async function consumeNativeLaunchPrefix(args: readonly string[]): Promise<string[]> {
  if (consumed) throw new Error('Native launch context was already consumed.');
  consumed = true;
  const result = [...args];
  const reserved = (value: string) => /^--native-(powershell|python|git|codex)/.test(value);
  if (result[0] !== '--native-powershell' && result[0] !== '--native-python') {
    if (result.some(reserved)) throw new Error('Native launch prefix must occur exactly once before the command.');
    return result;
  }
  const chosen = result[0] === '--native-python' ? 'python' : 'powershell';
  if ((chosen === 'powershell') !== (process.platform === 'win32')) throw new Error('Native launch engine does not match this platform.');
  if (result.length < 9 || result[2] !== `--native-${chosen}-sha256` || result[4] !== '--native-git' || result[6] !== '--native-git-sha256') {
    throw new Error('Invalid native launch prefix.');
  }
  const context = Object.freeze({ executable: result[1]!, sha256: result[3]! });
  const git = Object.freeze({ executable: result[5]!, sha256: result[7]! });
  let offset = 8;
  let codex: Readonly<NativeCodexContext> | null = null;
  if (result[offset] === '--native-codex') {
    if (result.length < 15 || result[10] !== '--native-codex-sha256' || result[12] !== '--native-codex-version'
      || !/^\d+\.\d+\.\d+$/.test(result[13]!)) throw new Error('Invalid explicit Codex runtime context.');
    codex = Object.freeze({ executable: result[9]!, sha256: result[11]!, version: result[13]!, platform: process.platform, architecture: process.arch });
    offset = 14;
  }
  if (result.slice(offset).some(reserved)) throw new Error('Invalid native launch prefix.');
  await verifyNativeExecutable(context);
  await verifyNativeExecutable(git);
  if (codex) await verifyNativeExecutable(codex, 512 * 1024 * 1024);
  selected = context;
  selectedGit = git;
  selectedCodex = codex;
  engine = chosen;
  return result.slice(offset);
}
