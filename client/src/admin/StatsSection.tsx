import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { toError } from '../api';
import { ErrorBox, Loading } from '../components/Status';
import { getAdminStats } from './adminApi';
import type { AdminStats } from '../types';

// "Mon", "Tue" … for a UTC day (YYYY-MM-DD). The server counts days in UTC, so the label uses UTC too.
function weekdayOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
}

function cooldownText(seconds: number): string {
  if (seconds >= 60) return `${Math.ceil(seconds / 60)} min`;
  return `${seconds} s`;
}

function Card({ label, value, children }: { label: string; value: number | string; children?: ReactNode }) {
  return (
    <div className="admin-card">
      <span className="admin-card-label">{label}</span>
      <strong className="admin-card-value">{value}</strong>
      {children && <span className="meta">{children}</span>}
    </div>
  );
}

function Flag({ label, on }: { label: string; on: boolean }) {
  return (
    <li>
      {label}: <span className={on ? 'flag on' : 'flag'}>{on ? 'on' : 'off'}</span>
    </li>
  );
}

// Plain divs as bars: the height is a share of the largest count, so the tallest bar is full height.
function WeekChart({ days }: { days: { day: string; count: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  return (
    <div className="bar-chart" role="img" aria-label="AI requests per day, last 7 days">
      {days.map((d) => (
        <div key={d.day} className="bar-col" title={`${d.day}: ${d.count}`}>
          <span className="bar-count">{d.count}</span>
          <div className="bar-track">
            <div className="bar" style={{ height: `${(d.count / max) * 100}%` }} />
          </div>
          <span className="bar-label">{weekdayOf(d.day)}</span>
        </div>
      ))}
    </div>
  );
}

function StatsContent({ stats }: { stats: AdminStats }) {
  const { ai } = stats;
  const usedPct = ai.dailyLimit > 0 ? Math.min(100, (ai.usedToday / ai.dailyLimit) * 100) : 0;
  return (
    <>
      <div className="admin-cards">
        <Card label="Users" value={stats.users.total}>
          {stats.users.verified} verified · {stats.users.admins} admin{stats.users.admins === 1 ? '' : 's'} ·{' '}
          {stats.users.google} Google · {stats.users.newLast7Days} new in 7 days
        </Card>
        <Card label="Posts" value={stats.posts.total}>
          {stats.posts.withoutOwner} without owner · {stats.posts.newLast7Days} new in 7 days
        </Card>
        <Card label="Chats" value={stats.chats.total} />
      </div>

      <div className="admin-two-col">
        <div>
          <h3 className="admin-subhead">Top authors</h3>
          {stats.posts.topAuthors.length === 0 ? (
            <p className="empty">No posts yet.</p>
          ) : (
            <ol className="admin-list">
              {stats.posts.topAuthors.map((a, i) => (
                <li key={`${a.name}-${i}`}>
                  <span>{a.name}</span> <span className="meta">{a.count} posts</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div>
          <h3 className="admin-subhead">Features</h3>
          <ul className="admin-list">
            <Flag label="Email (verification and reset)" on={stats.features.email} />
            <Flag label="Google sign-in" on={stats.features.google} />
          </ul>
        </div>
      </div>

      <h3 className="admin-subhead">AI usage</h3>
      <div className="admin-card admin-ai">
        <p className="admin-ai-line">
          <span className={ai.enabled ? 'flag on' : 'flag'}>{ai.enabled ? 'enabled' : 'paused'}</span>{' '}
          <span className={ai.configured ? 'flag on' : 'flag'}>{ai.configured ? 'key configured' : 'no key'}</span>{' '}
          <span className="meta">
            {ai.provider} · {ai.model}
          </span>
        </p>

        {ai.dailyLimit > 0 ? (
          <>
            <p className="meta">
              Used today: {ai.usedToday} of {ai.dailyLimit} (UTC day)
            </p>
            <div
              className="progress"
              role="progressbar"
              aria-label="AI requests used today"
              aria-valuemin={0}
              aria-valuemax={ai.dailyLimit}
              aria-valuenow={ai.usedToday}
            >
              <div className="progress-fill" style={{ width: `${usedPct}%` }} />
            </div>
          </>
        ) : (
          <p className="meta">Used today: {ai.usedToday} (no daily limit)</p>
        )}

        {ai.cooldownSeconds > 0 && (
          <p className="notice admin-cooldown">
            The provider asked us to slow down. AI requests answer 429 for another {cooldownText(ai.cooldownSeconds)}.
          </p>
        )}

        <h4 className="admin-subhead">Last 7 days</h4>
        <WeekChart days={ai.last7Days} />

        <h4 className="admin-subhead">Top users today</h4>
        {ai.topUsersToday.length === 0 ? (
          <p className="empty">No AI requests today.</p>
        ) : (
          <ol className="admin-list">
            {ai.topUsersToday.map((u, i) => (
              <li key={`${u.userId}-${i}`}>
                <span>{u.name ?? 'deleted user'}</span> <span className="meta">{u.count} requests</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </>
  );
}

// The Overview section. Its own loading and error state: a failure here does not affect the users table.
export default function StatsSection() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    return getAdminStats()
      .then(setStats)
      .catch((err: unknown) => setError(toError(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="admin-section" aria-labelledby="admin-overview">
      <div className="page-head">
        <h2 id="admin-overview">Overview</h2>
        <button type="button" className="button secondary small" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <ErrorBox error={error} />
      {loading && !stats && <Loading />}
      {stats && <StatsContent stats={stats} />}
    </section>
  );
}
