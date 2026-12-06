const TRACK_KEY = /^[0-9]+[a-z]?$/;

/** The only text that starts a merge in driver mode. The key must match `^[0-9]+[a-z]?$`. */
export function mergeApprovedLine(key: string): string {
  if (!TRACK_KEY.test(key)) throw new Error(`Invalid track key: ${JSON.stringify(key)}`);
  return `MERGE APPROVED ${key}`;
}
