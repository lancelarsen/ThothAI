/** Keep legacy Windows identities exact; POSIX encodes device and inode separately. */
export function isNativeIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^(windows|posix):[a-f0-9]{48}$/.test(value);
}
