export function currentQuotaUsage(quota, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const lastUpdated = Date.parse(quota.last_updated);
  const age = now.getTime() - lastUpdated;
  return {
    daily: quota.last_reset === today ? (quota.calls_today ?? 0) : 0,
    minute: age >= 0 && age < 60_000 ? (quota.calls_this_min ?? 0) : 0,
  };
}

export function jobSuccessRate(runs) {
  if (!runs.length) return null;
  const successful = runs.filter((run) => run.status === 'ok').length;
  return Math.round(successful / runs.length * 100);
}
