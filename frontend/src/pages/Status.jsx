import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { currentQuotaUsage, jobSuccessRate } from '../lib/status';
import { Activity, AlertCircle, CheckCircle2, Minus, Timer } from 'lucide-react';

const STATUS_META = {
  ok: { color: 'status-ok', icon: CheckCircle2, label: 'Healthy' },
  partial: { color: 'status-warn', icon: AlertCircle, label: 'Partial' },
  error: { color: 'status-error', icon: AlertCircle, label: 'Error' },
};

function StatusDot({ status }) {
  const meta = STATUS_META[status] || STATUS_META.error;
  const Icon = meta.icon;
  return (
    <span className={`status-dot ${meta.color}`} aria-label={meta.label}>
      <Icon size={16} />
    </span>
  );
}

function formatAge(dateStr) {
  if (!dateStr) return '—';
  const then = new Date(dateStr);
  const now = new Date();
  const diff = Math.max(0, Math.floor((now - then) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export default function StatusPage() {
  const [jobs, setJobs] = useState([]);
  const [history, setHistory] = useState([]);
  const [quotas, setQuotas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [quotaUnavailable, setQuotaUnavailable] = useState(false);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let mounted = true;
    let refreshTimer;
    async function load() {
      try {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const [jobsRes, historyRes, quotaRes] = await Promise.all([
          supabase.from('health_checks').select('*').order('last_run', { ascending: false }),
          supabase.from('health_check_history').select('job_name,status,last_run').gte('last_run', since).order('last_run', { ascending: false }),
          supabase.from('api_quota_log').select('*').order('last_updated', { ascending: false }),
        ]);

        if (!mounted) return;

        if (jobsRes.error) throw jobsRes.error;
        setError(null);
        setHistoryUnavailable(Boolean(historyRes.error));
        setQuotaUnavailable(Boolean(quotaRes.error));
        setJobs(jobsRes.data || []);
        setHistory(historyRes.data || []);
        setQuotas(quotaRes.data || []);
        setNow(new Date());
      } catch (e) {
        if (mounted) setError(e.message);
      } finally {
        if (mounted) {
          setLoading(false);
          refreshTimer = setTimeout(load, 30_000);
        }
      }
    }
    load();
    return () => {
      mounted = false;
      clearTimeout(refreshTimer);
    };
  }, []);

  const historyByJob = history.reduce((acc, row) => {
    acc[row.job_name] = acc[row.job_name] || [];
    acc[row.job_name].push(row);
    return acc;
  }, {});

  if (loading) {
    return (
      <div className="status-page skeleton-container">
        <div className="skeleton-header" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="status-page error-state">
        <AlertCircle size={32} />
        <h2>Status page failed to load</h2>
        <p>{error}</p>
      </div>
    );
  }

  return (
    <div className="status-page">
      <header className="status-header">
        <Activity size={24} />
        <div>
          <h2>Pipeline Status</h2>
          <p className="text-secondary">
            Last-run health, 24h success rate, and API quota headroom for the data ingestors.
          </p>
        </div>
      </header>

      <section className="status-section">
        <h3>Ingestor Health</h3>
        <div className="status-table-wrapper">
          <table className="status-table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Status</th>
                <th title="Percentage of recorded runs completed without reported errors or partial results">24h Success</th>
                <th>Last Run</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {jobs.length === 0 && (
                <tr>
                  <td colSpan={5} className="status-empty">
                    No health checks yet. Runs will populate this table once ingestors execute.
                  </td>
                </tr>
              )}
              {jobs.map((job) => {
                const rate = jobSuccessRate(historyByJob[job.job_name] || []);
                return (
                  <tr key={job.job_name}>
                    <td className="job-name">{job.job_name}</td>
                    <td>
                      <div className="status-cell">
                        <StatusDot status={job.status} />
                        <span className="status-label">{job.status}</span>
                      </div>
                    </td>
                    <td>
                      {rate === null ? (
                        <span className="text-muted"><Minus size={14} /> {historyUnavailable ? 'unavailable' : 'no runs'}</span>
                      ) : (
                        <span className={`rate ${rate >= 80 ? 'rate-good' : rate >= 50 ? 'rate-warn' : 'rate-bad'}`}>
                          {rate}%
                        </span>
                      )}
                    </td>
                    <td className="text-muted">
                      <Timer size={14} />
                      {formatAge(job.last_run)}
                    </td>
                    <td className="detail-cell" title={job.detail}>
                      {job.detail || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="status-section">
        <h3>API Quota Headroom</h3>
        <div className="quota-grid">
          {quotas.length === 0 && (
            <div className="status-empty">
              {quotaUnavailable ? 'Quota data is temporarily unavailable.' : 'No quota data yet. Quota counters populate as ingestors log API calls.'}
            </div>
          )}
          {quotas.map((q) => {
            const usage = currentQuotaUsage(q, now);
            const used = Math.min(100, Math.round((usage.daily / Math.max(1, q.daily_limit || 1)) * 100));
            return (
              <div key={q.source_name} className="quota-card">
                <div className="quota-title">{q.source_name}</div>
                <div className="quota-numbers">
                  {usage.daily} / {q.daily_limit} today (UTC)
                </div>
                <div className="quota-bar-bg">
                  <div
                    className={`quota-bar-fill ${used >= 80 ? 'quota-high' : used >= 50 ? 'quota-mid' : 'quota-low'}`}
                    style={{ width: `${used}%` }}
                  />
                </div>
                {q.per_min_limit ? <div className="quota-minute">{usage.minute} / {q.per_min_limit} per minute</div> : null}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
