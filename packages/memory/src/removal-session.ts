import { canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { NativeBridge } from "../../filesystem/src/native-bridge.js";
import { createNativeBridge } from "../../filesystem/src/platform-bridge.js";
import { readTransactionBinding } from "../../transactions/src/store.js";
import { indexAssert } from "../../contracts/src/learning-index.js";
import type { RemovalBinding } from "../../contracts/src/learning-removal.js";
import { loadRemovalGuard } from "./removal-guard.js";

/** The held native lease excludes cooperating writers. The SQLite view must not repair or write. */
export async function openRemovalSession(projectRoot:string,storageRoot:string,identity:{projectId:string;checkoutId?:string}) {
  const root=await canonicalProjectRoot(projectRoot),container=await canonicalProjectRoot(storageRoot),bridge=await createNativeBridge();
  try {
    const native=await bridge.request<{projectRoot:string;storageRoot:string;rootIdentity:string;storageRootIdentity:string;parentGuard:boolean;vaultCreated:boolean}>("init",{projectRoot:root,storageRoot:container,parentPid:process.pid,creationPolicy:"existing-only"});
    indexAssert(native.projectRoot===root&&native.parentGuard&&!native.vaultCreated,"An existing held learning workspace is required.");
    const storeBinding={canonicalProjectRoot:root,rootIdentity:native.rootIdentity,storageRootIdentity:native.storageRootIdentity,projectId:identity.projectId,...(identity.checkoutId?{checkoutId:identity.checkoutId}:{})};
    const view=readTransactionBinding({storageRoot:native.storageRoot,binding:storeBinding,assertLease:()=>bridge.assertAlive()});
    indexAssert(view.pendingTransactionIds.length===0,"Pending installation work blocks learning access.");
    const binding:RemovalBinding={projectRoot:root,storageRoot:native.storageRoot,rootIdentity:native.rootIdentity,storageRootIdentity:native.storageRootIdentity,projectId:identity.projectId,checkoutId:identity.checkoutId??view.installation.checkoutId};
    const guard=await loadRemovalGuard(bridge,binding);
    return {root,container,bridge,binding,native,guard,installation:view.installation,
      async refreshGuard(){return loadRemovalGuard(bridge,binding);},
      async verify(){await bridge.request("verify");const current=readTransactionBinding({storageRoot:native.storageRoot,binding:storeBinding,assertLease:()=>bridge.assertAlive()});indexAssert(JSON.stringify(current.installation)===JSON.stringify(view.installation)&&current.pendingTransactionIds.length===0,"Learning changed installation state.");},
      async close(){await bridge.close();},
    };
  } catch(error) {await bridge.close();throw error;}
}
export type RemovalSession=Awaited<ReturnType<typeof openRemovalSession>>;
