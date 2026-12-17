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
    <div className="card grid content-start gap-1 p-4">
      <span className="text-muted text-sm">{label}</span>
      <strong className="font-serif text-3xl tabular-nums">{value}</strong>
      {children && <span className="meta leading-relaxed">{children}</span>}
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

function Subhead({ children }: { children: ReactNode }) {
  return <h3 className="text-ink-soft mt-6 mb-2 font-sans text-sm font-semibold">{children}</h3>;
}

const CHART_HEIGHT = 100;

// The bars are an SVG, not divs with a height in a style attribute: the production CSP is
// `style-src 'self'` with no 'unsafe-inline' (client/Caddyfile), so an inline style is dropped by
// the browser and every bar would come out the same size. SVG geometry is attributes, which the
// CSP does not touch.
// The labels stay in HTML below the chart, so the SVG can hold rectangles only and stretch to the
// full width (preserveAspectRatio="none") without the text being stretched with it.
function WeekChart({ days }: { days: { day: string; count: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const step = 10;
  const barWidth = 6;
  return (
    <div className="mt-2">
      <svg
        viewBox={`0 0 ${days.length * step} ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
        className="text-accent h-28 w-full"
        role="img"
        aria-label="AI requests per day, last 7 days"
      >
        {days.map((d, i) => {
          const height = Math.round((d.count / max) * CHART_HEIGHT);
          const x = i * step + (step - barWidth) / 2;
          return (
            <g key={d.day}>
              <title>{`${d.day}: ${d.count}`}</title>
              {/* The track makes an empty day readable instead of invisible. */}
              <rect x={x} y={0} width={barWidth} height={CHART_HEIGHT} fill="currentColor" opacity="0.12" />
              <rect x={x} y={CHART_HEIGHT - height} width={barWidth} height={Math.max(height, 1)} fill="currentColor" />
            </g>
          );
        })}
      </svg>
      <div className="mt-1.5 flex">
        {days.map((d) => (
          <div key={d.day} className="min-w-0 flex-1 text-center">
            <div className="text-muted text-xs">{weekdayOf(d.day)}</div>
            <div className="text-ink-soft text-xs tabular-nums">{d.count}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Same reason as the chart: the filled part is a rect, not a div with a width in a style.
function UsageBar({ used, limit }: { used: number; limit: number }) {
  const filled = Math.min(100, Math.round((used / limit) * 100));
  return (
    <svg
      viewBox="0 0 100 6"
      className="text-accent h-2.5 w-full"
      preserveAspectRatio="none"
      role="progressbar"
      aria-label="AI requests used today"
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={used}
    >
      <rect x="0" y="0" width="100" height="6" rx="3" fill="currentColor" opacity="0.15" />
      {filled > 0 && <rect x="0" y="0" width={filled} height="6" rx="3" fill="currentColor" />}
    </svg>
  );
}

function StatsContent({ stats }: { stats: AdminStats }) {
  const { ai } = stats;
  return (
    <>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Card label="Users" value={stats.users.total}>
          {stats.users.verified} verified · {stats.users.admins} admin{stats.users.admins === 1 ? '' : 's'} ·{' '}
          {stats.users.google} Google · {stats.users.newLast7Days} new in 7 days
        </Card>
        <Card label="Posts" value={stats.posts.total}>
          {stats.posts.withoutOwner} without owner · {stats.posts.newLast7Days} new in 7 days
        </Card>
        <Card label="Chats" value={stats.chats.total} />
      </div>

      <div className="grid gap-x-8 sm:grid-cols-2">
        <div>
          <Subhead>Top authors</Subhead>
          {stats.posts.topAuthors.length === 0 ? (
            <p className="empty">No posts yet.</p>
          ) : (
            <ol className="m-0 grid list-decimal gap-1 pl-5 text-sm">
              {stats.posts.topAuthors.map((a, i) => (
                <li key={`${a.name}-${i}`} className="break-words">
                  <span>{a.name}</span> <span className="meta">{a.count} posts</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div>
          <Subhead>Features</Subhead>
          <ul className="m-0 grid list-none gap-1.5 p-0 text-sm">
            <Flag label="Email (verification and reset)" on={stats.features.email} />
            <Flag label="Google sign-in" on={stats.features.google} />
          </ul>
        </div>
      </div>

      <Subhead>AI usage</Subhead>
      <div className="card grid gap-3 p-4">
        <p className="m-0 flex flex-wrap items-center gap-2">
          <span className={ai.enabled ? 'flag on' : 'flag'}>{ai.enabled ? 'enabled' : 'paused'}</span>
          <span className={ai.configured ? 'flag on' : 'flag'}>{ai.configured ? 'key configured' : 'no key'}</span>
          <span className="meta">
            {ai.provider} · {ai.model}
          </span>
        </p>

        {ai.dailyLimit > 0 ? (
          <div className="grid gap-1.5">
            <p className="meta m-0">
              Used today: {ai.usedToday} of {ai.dailyLimit} (UTC day)
            </p>
            <UsageBar used={ai.usedToday} limit={ai.dailyLimit} />
          </div>
        ) : (
          <p className="meta m-0">Used today: {ai.usedToday} (no daily limit)</p>
        )}

        {ai.cooldownSeconds > 0 && (
          <p className="bg-warn-soft text-warn-ink m-0 rounded-lg px-4 py-3 text-sm">
            The provider asked us to slow down. AI requests answer 429 for another {cooldownText(ai.cooldownSeconds)}.
          </p>
        )}

        <div>
          <Subhead>Last 7 days</Subhead>
          <WeekChart days={ai.last7Days} />
        </div>

        <div>
          <Subhead>Top users today</Subhead>
          {ai.topUsersToday.length === 0 ? (
            <p className="empty">No AI requests today.</p>
          ) : (
            <ol className="m-0 grid list-decimal gap-1 pl-5 text-sm">
              {ai.topUsersToday.map((u, i) => (
                <li key={`${u.userId}-${i}`} className="break-words">
                  <span>{u.name ?? 'deleted user'}</span> <span className="meta">{u.count} requests</span>
                </li>
              ))}
            </ol>
          )}
        </div>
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
    <section className="mt-10" aria-labelledby="admin-overview">
      <div className="flex items-center justify-between gap-4">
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
