/**
 * Compact elapsed time between two epoch-second timestamps.
 * @param startedAt - start, epoch seconds; empty string when missing
 * @param endedAt - end, epoch seconds; defaults to `now`
 * @param now - current time, epoch seconds
 * @returns '42s', '9m', '1h 04m' or '2d 3h'
 */
export function formatElapsed(startedAt?: number, endedAt?: number, now: number = Date.now() / 1000): string {
  if (startedAt === undefined || startedAt === null) return '';
  const total = Math.max(0, Math.floor((endedAt ?? now) - startedAt));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
