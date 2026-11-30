export function maskDestination(destination: string): string {
  const value = destination.trim();
  if (!value) {
    return '';
  }

  const prefix = value.startsWith('+') ? '+' : '';
  const body = prefix ? value.slice(1) : value;
  if (!body) {
    return `${prefix}*`;
  }

  const visibleCount = Math.min(4, Math.max(0, body.length - 1));
  const visible = visibleCount > 0 ? body.slice(-visibleCount) : '';
  const hidden = '*'.repeat(Math.max(1, body.length - visibleCount));

  return `${prefix}${hidden}${visible}`;
}
