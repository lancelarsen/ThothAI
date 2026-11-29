import { fileURLToPath } from "node:url";
import { nativeLaunchContext, verifyNativeExecutable, type NativeLaunchContext } from "./launch-context.js";
import { NativeBridge } from "./native-bridge.js";

/** One Windows native owner for the checkout lock, root handles, and serialized moves. */
export class WindowsBridge extends NativeBridge {
  constructor(verifiedContext?: Readonly<NativeLaunchContext>) {
    if (nativeLaunchContext() !== null && verifiedContext !== nativeLaunchContext()) {
      throw new Error("Explicit native context requires the verified bridge factory.");
    }
    if (process.platform !== "win32") {
      throw new Error("The physical workspace requires Windows and local NTFS.");
    }
    // Source assets ship with the private package; they are not fetched at runtime.
    const script = fileURLToPath(new URL("../../../../packages/filesystem/native/windows/bridge.ps1", import.meta.url));
    super(verifiedContext?.executable ?? "pwsh", ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", script]);
  }
}

/** Recheck the explicit executable immediately before each protocol bridge spawn. */
export async function createWindowsBridge(): Promise<WindowsBridge> {
  const context = nativeLaunchContext();
  if (context) await verifyNativeExecutable(context);
  return new WindowsBridge(context ?? undefined);
}
