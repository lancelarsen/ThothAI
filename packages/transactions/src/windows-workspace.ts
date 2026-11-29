/** Compatibility exports for callers using the original Windows workspace module. */
export { openWorkspace as openWindowsWorkspace } from "./workspace.js";
export type { Workspace as WindowsWorkspace, WorkspaceOptions as WindowsWorkspaceOptions } from "./workspace.js";
