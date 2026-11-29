import { fileURLToPath } from 'node:url';
import { NativeBridge } from './native-bridge.js';
import { createWindowsBridge } from './windows-bridge.js';
import { nativeEngine, nativeLaunchContext, verifyNativeExecutable } from './launch-context.js';

/** Select packaged platform code only; project files never select an executable. */
export async function createNativeBridge(): Promise<NativeBridge> {
  if (process.platform === 'win32') return createWindowsBridge();
  if (process.platform !== 'darwin' && process.platform !== 'linux') throw new Error(`Native workspace is unavailable on ${process.platform}.`);
  const context = nativeLaunchContext();
  if (!context || nativeEngine() !== 'python') throw new Error('Unix workspace requires the verified Python context from Thoth bootstrap.');
  await verifyNativeExecutable(context);
  const script = fileURLToPath(new URL('../../../../packages/filesystem/native/posix/bridge.py', import.meta.url));
  return new NativeBridge(context.executable, ['-I', '-B', script]);
}
