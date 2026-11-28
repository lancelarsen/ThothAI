export const SUPPORTED_NODE_MESSAGE="Helper binding requires supported Node 24.22.3 or later in major 24.";

/** Shared admission policy; accepting a version does not verify runtime bytes. */
export function supportsNodeVersion(version:string):boolean {
  const [major,minor,patch]=version.split(".").map(Number);
  return /^24\.\d+\.\d+$/.test(version)&&major===24&&minor!==undefined&&(minor>22||minor===22&&patch!==undefined&&patch>=3);
}
