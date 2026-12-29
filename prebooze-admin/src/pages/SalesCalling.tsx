import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Tag, SearchBox, Kpi } from '../components/ui';
import {
  liveSalesCalling, liveSalesIncentive, liveMe, LiveApiError, SALES_CALL_OUTCOMES,
  type LiveSalesCart, type LiveSalesCustomer, type LiveSalesStaff, type LiveSalesDashboardRow, type LiveIncentiveMonth, type LiveIncentiveBooking,
  type LiveReassignmentLog, type LiveSalesSettings, type LiveSalesBookingDetail, type LiveCallLog,
} from '../lib/liveApi';
import { useLiveSession } from '../lib/useLiveSession';
import { useLiveGate, LiveHeaderBar } from '../components/LiveChrome';
import { Phone } from 'lucide-react';

// One shared outcome/status vocabulary for BOTH queues (Saket's "merge the
// status of abandoned cart and customers" ask, 2026-12-22) — a call logged
// from either page lands in the exact same bucket, same labels, same tabs.
const OUTCOME_LABELS: Record<string, string> = {
  no_answer: 'No answer (Attempted)', calling_done: 'Calling done (Contacted)', interested: 'Interested', not_interested: 'Not interested',
  will_book: 'Will book', converted: 'Converted', unreachable: 'Unreachable',
};
const STATUS_TABS = ['All', 'New', 'Contacted', 'Interested', 'Converted', 'Not interested', 'Unreachable'];
const STATUS_COLOR: Record<string, string> = {
  New: 'tag-amber', Contacted: 'tag-amber', Interested: 'tag-green',
  Converted: 'tag-green', 'Not interested': 'tag-red', Unreachable: 'tag-red',
};

// Quick-action links — one real friction point from live use: she was
// manually dialing numbers off the screen. +91/spaces stripped for wa.me's
// international-digits-only format; tel: tolerates the raw string fine.
// The WhatsApp link now also pre-fills a real message naming the signed-in
// Sales Person (Saket's ask, 2026-12-22) — wa.me's `?text=` just opens the
// chat with that text already typed, it's still her tapping Send herself,
// not an automated send.
function CallLinks({ phone, name, salesPersonName, context }: { phone: string; name: string; salesPersonName: string; context: string }) {
  const digits = phone.replace(/[^\d]/g, '');
  const message = `Hi ${name || 'there'}, this is ${salesPersonName || 'the Prebooze team'} from Prebooze, calling in regards to ${context}.`;
  return (
    <span style={{ display: 'inline-flex', gap: 6, marginLeft: 6 }}>
      <a href={`tel:${phone}`} className="btn btn-ghost btn-sm" style={{ padding: '1px 6px', fontSize: 11 }} title="Call">📞</a>
      <a href={`https://wa.me/${digits}?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm" style={{ padding: '1px 6px', fontSize: 11 }} title="WhatsApp">💬</a>
    </span>
  );
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
}

/** Full per-call attribution (Saket's "manager must see who called and how
 * many times each" ask, 2026-12-29) — until now this queue only ever
 * showed "N calls so far — last: outcome (time)", with no staff name
 * anywhere, even though CallLog.staffId was always recorded. Shows every
 * call (newest first) with who made it, plus a per-staff tally when more
 * than one person has touched this lead — the exact "who calls how many
 * times" view a manager needs to check whether a reassign actually spread
 * the work or just handed it to someone who's also not calling. */
function CallLogHistory({ logs }: { logs: LiveCallLog[] }) {
  const [expanded, setExpanded] = useState(false);
  if (logs.length === 0) return null;
  const tally = new Map<string, number>();
  for (const l of logs) tally.set(l.staff?.name ?? 'Unknown', (tally.get(l.staff?.name ?? 'Unknown') ?? 0) + 1);
  const byStaff = [...tally.entries()];
  return (
    <div className="tiny muted" style={{ marginTop: 6 }}>
      {logs.length} call{logs.length > 1 ? 's' : ''} so far — last by <span className="bold">{logs[0].staff?.name ?? 'Unknown'}</span>: {OUTCOME_LABELS[logs[0].outcome] ?? logs[0].outcome} ({formatDateTime(logs[0].calledAt)})
      {logs[0].note && <div style={{ marginTop: 2 }}>Note: {logs[0].note}</div>}
      {byStaff.length > 1 && (
        <div style={{ marginTop: 2 }}>{byStaff.map(([name, n]) => `${name}: ${n}`).join(' · ')}</div>
      )}
      <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 4, padding: '2px 6px' }} onClick={() => setExpanded((v) => !v)}>
        {expanded ? 'Hide' : 'Show'} full call history
      </button>
      {expanded && (
        <div className="stack" style={{ gap: 4, marginTop: 6 }}>
          {logs.map((l) => (
            <div key={l.id}>
              {formatDateTime(l.calledAt)} — <span className="bold">{l.staff?.name ?? 'Unknown'}</span> — {OUTCOME_LABELS[l.outcome] ?? l.outcome}
              {l.note && ` — ${l.note}`}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Shared call-log form — one real call attempt, always written to
 * CallLog (full history, see Saket's "see which call it happened on" ask),
 * never just overwriting a single "latest" field silently. Every field
 * gets the same label-row treatment (even a blank one) so the inputs
 * themselves all sit on the same baseline — the "Call back on" field used
 * to be the only one with a label, which pushed it down out of line with
 * the rest (real feedback, 2026-12-22). */
function CallLogForm({ onSubmit, busy, lastOutcome }: {
  onSubmit: (outcome: string, note: string, nextFollowUpAt: string) => void;
  busy: boolean;
  // The outcome whoever (Sales Person OR Manager) last actually selected
  // for this row — the dropdown used to always start back at "No answer"
  // regardless of what was really logged, making it look like nothing had
  // ever been chosen (real bug, 2026-12-23). Re-syncs whenever the row's
  // own data changes (a fresh load() after someone else logs a call too).
  lastOutcome?: string;
}) {
  const validLastOutcome = lastOutcome && (SALES_CALL_OUTCOMES as readonly string[]).includes(lastOutcome) ? lastOutcome : SALES_CALL_OUTCOMES[0];
  const [outcome, setOutcome] = useState<string>(validLastOutcome);
  const [note, setNote] = useState('');
  const [nextAt, setNextAt] = useState('');
  useEffect(() => { setOutcome(validLastOutcome); }, [validLastOutcome]);
  const fieldLabel: React.CSSProperties = { fontSize: 10, display: 'block', marginBottom: 2 };
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 6 }}>
      <div>
        <label className="tiny muted" style={fieldLabel}>Outcome</label>
        <select className="input" style={{ padding: '4px 6px', fontSize: 12, width: 140 }} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          {SALES_CALL_OUTCOMES.map((o) => <option key={o} value={o}>{OUTCOME_LABELS[o]}</option>)}
        </select>
      </div>
      <div style={{ flex: 1, minWidth: 120 }}>
        <label className="tiny muted" style={fieldLabel}>Note</label>
        <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: '100%' }} placeholder="Note…" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div>
        <label className="tiny muted" style={fieldLabel}>Call back on (optional)</label>
        <input type="datetime-local" className="input" style={{ padding: '4px 6px', fontSize: 12, width: 190 }} value={nextAt} onChange={(e) => setNextAt(e.target.value)} />
      </div>
      <button type="button" className="btn btn-pri btn-sm" disabled={busy} onClick={() => onSubmit(outcome, note, nextAt)}>
        {busy ? 'Saving…' : 'Log call'}
      </button>
    </div>
  );
}

/** Manager-only reassign control — naturally absent for a Sales Person,
 * since /admin/sales-calling/staff requires the module's 'approve' bit
 * they don't have (the fetch below just 403s and this never renders),
 * rather than needing its own separate role check here. */
function ReassignControl({ staffOptions, currentId, onReassign, busy }: {
  staffOptions: LiveSalesStaff[]; currentId: string | null; onReassign: (staffId: string) => void; busy: boolean;
}) {
  if (staffOptions.length === 0) return null;
  return (
    <select
      className="input chip" style={{ fontSize: 11, padding: '2px 6px', marginTop: 4 }}
      value={currentId ?? ''} disabled={busy}
      onChange={(e) => e.target.value && onReassign(e.target.value)}
    >
      <option value="" disabled>Reassign to…</option>
      {staffOptions.map((s) => <option key={s.id} value={s.id}>{s.name}{s.id === currentId ? ' (current)' : ''}</option>)}
    </select>
  );
}

export function SalesCallingCarts() {
  const session = useLiveSession();
  const { token } = session;
  const [allRows, setAllRows] = useState<LiveSalesCart[]>([]);
  const [staffOptions, setStaffOptions] = useState<LiveSalesStaff[]>([]);
  const [myName, setMyName] = useState('');
  const [myRole, setMyRole] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('All');
  const [eventF, setEventF] = useState('all');
  const [orgF, setOrgF] = useState('all');
  const [staleOnly, setStaleOnly] = useState(false);
  const [myProgress, setMyProgress] = useState<LiveIncentiveMonth | null>(null);

  const load = () => {
    setLoading(true);
    liveSalesCalling.carts().then(setAllRows).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load')).finally(() => setLoading(false));
    liveSalesCalling.staff().then((s) => setStaffOptions(s.filter((x) => x.roleName === 'Sales Person'))).catch(() => {});
    liveSalesIncentive.myProgress().then(setMyProgress).catch(() => {});
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);
  useEffect(() => { if (token) liveMe.get().then((m) => { setMyName(m.name); setMyRole(m.roleName); }).catch(() => {}); }, [token]);
  // A conversion someone ELSE confirms (a Sales Manager, or a second call
  // landing the sale) never reaches this browser tab on its own — this
  // page had no live-update channel, so "This month: 0/50" could sit stale
  // for hours after a real booking credited (real complaint, 2026-12-23).
  // A light poll is simpler than standing up a websocket for a 2-person
  // team; 60s keeps the progress banner and any pending-conversion flags
  // honest without hammering the API.
  useEffect(() => {
    if (!token) return;
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const gate = useLiveGate('Sales calling — carts', session);
  if (gate) return gate;

  // Only live/upcoming events in the actual queue (Saket's "show only live
  // events data" ask, 2026-12-22, confirmed as a hard filter, not a sort) —
  // the Event/Organizer dropdowns below still draw from allRows so a past
  // event/org can still be picked for reference, just listed after the
  // live ones.
  const rows = allRows.filter((r) => r.eventIsLive);

  const sortLiveFirst = (names: string[], isLive: (n: string) => boolean) =>
    [...names].sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || a.localeCompare(b));
  const eventOptions = sortLiveFirst(
    [...new Set(allRows.map((r) => r.event.title))],
    (name) => allRows.some((r) => r.event.title === name && r.eventIsLive),
  );
  const orgOptions = sortLiveFirst(
    [...new Set(allRows.map((r) => r.event.organizer?.brandName).filter((n): n is string => !!n))],
    (name) => allRows.some((r) => r.event.organizer?.brandName === name && r.eventIsLive),
  );

  let list = tab === 'All' ? rows : rows.filter((r) => r.salesStatus === tab);
  if (eventF !== 'all') list = list.filter((r) => r.event.title === eventF);
  if (orgF !== 'all') list = list.filter((r) => r.event.organizer?.brandName === orgF);
  if (staleOnly) list = list.filter((r) => r.isStale);
  if (query.trim()) {
    const q = query.trim().toLowerCase();
    list = list.filter((r) => (r.user.name + r.user.phone + r.event.title).toLowerCase().includes(q));
  }
  // Overdue/soonest callback first, no-callback items last — the whole
  // point of a callback reminder is to surface it, not leave it buried
  // under whatever's merely most recently assigned. Within the no-callback
  // group specifically, newest cart first (not just whatever order the API
  // happened to return) — a flat "callback asc, Infinity otherwise" sort
  // left every brand-new abandoned cart buried at the very bottom, since
  // none of them have a callback scheduled yet (real complaint, 2026-12-27).
  list = [...list].sort((a, b) => {
    const aAt = a.nextFollowUpAt ? new Date(a.nextFollowUpAt).getTime() : Infinity;
    const bAt = b.nextFollowUpAt ? new Date(b.nextFollowUpAt).getTime() : Infinity;
    if (aAt !== bAt) return aAt - bAt;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  // Tab counts off the full LIVE set (not the event/org/search-narrowed
  // list) — the tab strip is a status breakdown of everything actually in
  // the queue right now, same "done vs left" framing as the summary row.
  const tabCounts = Object.fromEntries(STATUS_TABS.map((t) => [t, t === 'All' ? rows.length : rows.filter((r) => r.salesStatus === t).length]));
  const doneCount = rows.filter((r) => r.salesStatus !== 'New').length;

  const logCall = async (id: string, outcome: string, note: string, nextAt: string, force?: boolean) => {
    setBusyId(id);
    try {
      await liveSalesCalling.logCartCall(id, { outcome, note: note.trim() || undefined, nextFollowUpAt: nextAt || null, force });
      load();
    } catch (e) {
      // Cooldown guard (SalesCallingService.assertNotTooSoon) — offer to
      // log anyway rather than just blocking silently.
      if (e instanceof LiveApiError && e.message.includes('Called') && !force) {
        if (window.confirm(`${e.message}\n\nLog it anyway?`)) return logCall(id, outcome, note, nextAt, true);
      }
      setErr(e instanceof LiveApiError ? e.message : 'Failed to log call');
    } finally {
      setBusyId(null);
    }
  };

  const reassign = async (id: string, staffId: string) => {
    setBusyId(id);
    try {
      await liveSalesCalling.reassignCart(id, staffId);
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to reassign');
    } finally {
      setBusyId(null);
    }
  };

  // Self-service version of the Manager's "split their backlog now" — a
  // Sales Person can offload their OWN overload to the rest of the team
  // without needing a Manager to do it for them (Saket's ask, 2026-12-27).
  // Moves BOTH carts and customers in one call (same underlying
  // redistributeStaffBacklog), even though this button only lives on the
  // Carts page — the result message says so explicitly to avoid confusion.
  const [myBacklogResult, setMyBacklogResult] = useState('');
  const splitMyBacklog = async () => {
    if (!window.confirm('Move your current open abandoned carts and customers to the rest of the team covering your city? This can\'t be undone.')) return;
    setLoading(true);
    try {
      const { carts, customers } = await liveSalesCalling.redistributeMyBacklog();
      setMyBacklogResult(`Moved ${carts} cart(s) and ${customers} customer(s) to your teammates.`);
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to split backlog');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="stack fade" style={{ maxWidth: 1000 }}>
      <LiveHeaderBar title="Abandoned carts — my queue" session={session} />
      <div className="page-hd">
        <h1 className="page-title">Abandoned carts to call</h1>
        <Tag label={`${rows.length} total`} cls="tag-amber" />
      </div>
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}

      {myProgress && (
        <div className="card" style={{ padding: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="tiny muted">This month:</span>
          <Tag label={`${myProgress.qualifyingBookings} / ${myProgress.targetAtComputation} paid bookings`} cls={myProgress.qualifyingBookings >= myProgress.targetAtComputation ? 'tag-green' : 'tag-amber'} />
          {myProgress.qualifyingBookings < myProgress.targetAtComputation && <span className="tiny muted">{myProgress.targetAtComputation - myProgress.qualifyingBookings} to go for incentive</span>}
          {myProgress.incentiveAmount > 0 && <Tag label={`₹${myProgress.incentiveAmount.toLocaleString('en-IN')} earned so far`} cls="tag-green" />}
        </div>
      )}
      {myRole === 'Sales Person' && (
        <div className="card" style={{ padding: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="tiny muted">Feeling overloaded?</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={splitMyBacklog}>Split my backlog with the team</button>
          {myBacklogResult && <span className="tiny muted">{myBacklogResult}</span>}
        </div>
      )}

      <div className="kpi-grid">
        <Kpi label="Total in queue" value={rows.length} />
        <Kpi label="Done (called at least once)" value={doneCount} />
        <Kpi label="Left to call" value={rows.length - doneCount} alert={rows.length - doneCount > 0} />
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {STATUS_TABS.map((t) => (
          <button key={t} type="button" className={`chip ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)}>
            {t} ({tabCounts[t]})
          </button>
        ))}
        <button type="button" className={`chip ${staleOnly ? 'on' : ''}`} onClick={() => setStaleOnly((v) => !v)}>
          Stale ({rows.filter((r) => r.isStale).length})
        </button>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <SearchBox value={query} onChange={setQuery} placeholder="Search name, phone, event…" style={{ flex: 1, minWidth: 180 }} />
        <select className="input chip" style={{ width: 170 }} value={eventF} onChange={(e) => setEventF(e.target.value)}>
          <option value="all">All events ▾</option>
          {eventOptions.map((e) => <option key={e} value={e}>{e}</option>)}
        </select>
        <select className="input chip" style={{ width: 170 }} value={orgF} onChange={(e) => setOrgF(e.target.value)}>
          <option value="all">All organizers ▾</option>
          {orgOptions.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>

      {loading && <div className="tiny muted">Loading…</div>}
      {!loading && list.length === 0 && <div className="card muted small">Nothing here right now.</div>}
      {list.map((c) => (
        <div key={c.id} className="card" style={{ padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700 }}>{c.user.name || 'Unnamed'} <span className="tiny muted">· {c.user.phone}</span><CallLinks phone={c.user.phone} name={c.user.name} salesPersonName={myName} context={`your booking for ${c.event.title}`} /></div>
              <div className="tiny muted">{c.event.title}{c.event.organizer ? ` (${c.event.organizer.brandName})` : ''} · ₹{c.total} · {c.user.city || 'no city'}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <Tag label={c.salesStatus} cls={STATUS_COLOR[c.salesStatus] ?? 'tag-amber'} />
              {c.isStale && <Tag label="Stale" cls="tag-red" />}
              {c.nextFollowUpAt && <div className="tiny muted" style={{ marginTop: 4 }}>Callback: {formatDateTime(c.nextFollowUpAt)}</div>}
              <div><ReassignControl staffOptions={staffOptions} currentId={c.assignedTo?.id ?? null} busy={busyId === c.id} onReassign={(sid) => reassign(c.id, sid)} /></div>
            </div>
          </div>
          <CallLogHistory logs={c.callLogs} />
          <CallLogForm busy={busyId === c.id} lastOutcome={c.callLogs[0]?.outcome} onSubmit={(o, n, a) => logCall(c.id, o, n, a)} />
        </div>
      ))}
    </div>
  );
}

const GENDER_OPTIONS = ['male', 'female', 'other'];

/** "Do they have the app?" — a Sales Person asking this on the call is the
 * one real way to correct a stale lastLoginPlatform (set once, from the
 * guest's own last OTP verify, which may well predate installing the app
 * or may never update again if they always stay on web) — same manual-
 * override pattern the main Customers directory page already has, just
 * surfaced here where Sales actually talks to people (Saket's ask,
 * 2026-12-23). Shown with the real last-login date/platform for context,
 * not gated behind missing data the way ProfileFixForm is. */
function AppPlatformControl({ lastLoginAt, lastLoginPlatform, busy, onSave }: {
  lastLoginAt: string | null; lastLoginPlatform: string | null; busy: boolean; onSave: (platform: 'app' | 'web') => void;
}) {
  // Controlled by the real saved value (not reset to a blank placeholder
  // after each save) — a hardcoded value="" made every save LOOK like it
  // did nothing, since the dropdown always snapped back to "Ask…"
  // regardless of what was just picked (real bug, 2026-12-23).
  const value = lastLoginPlatform === 'app' || lastLoginPlatform === 'web' ? lastLoginPlatform : '';
  return (
    <div className="tiny muted" style={{ marginTop: 6, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span>
        Last login: {lastLoginAt ? formatDateTime(lastLoginAt) : 'never'} · {lastLoginPlatform === 'app' ? 'App' : lastLoginPlatform === 'web' ? 'Web' : 'unknown'}
      </span>
      <span>— has the app?</span>
      <select
        className="input chip" style={{ padding: '2px 6px', fontSize: 11, width: 90 }} disabled={busy}
        value={value} onChange={(e) => { if (e.target.value) onSave(e.target.value as 'app' | 'web'); }}
      >
        <option value="" disabled>Ask…</option>
        <option value="app">Yes, app</option>
        <option value="web">No, web only</option>
      </select>
      {busy && <span>Saving…</span>}
    </div>
  );
}

/** City/gender quick-fix — shown inline whenever either is missing on the
 * guest's real profile, not just a note on this row (Saket's "she will
 * call them and update the gender and city" ask, 2026-12-22). Writes
 * straight to User.city/gender via updateCustomerProfile. */
function ProfileFixForm({ city, gender, onSave, busy }: {
  city: string; gender: string; onSave: (city: string, gender: string) => void; busy: boolean;
}) {
  const [cityVal, setCityVal] = useState(city);
  const [genderVal, setGenderVal] = useState(gender);
  const fieldLabel: React.CSSProperties = { fontSize: 10, display: 'block', marginBottom: 2 };
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 6, padding: 8, background: 'rgba(255,196,0,.06)', borderRadius: 6 }}>
      <div>
        <label className="tiny muted" style={fieldLabel}>City (missing — ask on the call)</label>
        <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 160 }} placeholder="e.g. Nagpur" value={cityVal} onChange={(e) => setCityVal(e.target.value)} />
      </div>
      <div>
        <label className="tiny muted" style={fieldLabel}>Gender</label>
        <select className="input" style={{ padding: '4px 6px', fontSize: 12, width: 120 }} value={genderVal} onChange={(e) => setGenderVal(e.target.value)}>
          <option value="">—</option>
          {GENDER_OPTIONS.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
      </div>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy || (!cityVal.trim() && !genderVal)} onClick={() => onSave(cityVal.trim(), genderVal)}>
        {busy ? 'Saving…' : 'Save profile'}
      </button>
    </div>
  );
}

export function SalesCallingCustomers() {
  const session = useLiveSession();
  const { token } = session;
  const [rows, setRows] = useState<LiveSalesCustomer[]>([]);
  const [staffOptions, setStaffOptions] = useState<LiveSalesStaff[]>([]);
  const [myName, setMyName] = useState('');
  const [myRole, setMyRole] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('All');
  const [staleOnly, setStaleOnly] = useState(false);
  const [appFilter, setAppFilter] = useState<'all' | 'app' | 'web'>('all');
  const [myProgress, setMyProgress] = useState<LiveIncentiveMonth | null>(null);

  const load = () => {
    setLoading(true);
    liveSalesCalling.customers().then(setRows).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load')).finally(() => setLoading(false));
    liveSalesCalling.staff().then((s) => setStaffOptions(s.filter((x) => x.roleName === 'Sales Person'))).catch(() => {});
    liveSalesIncentive.myProgress().then(setMyProgress).catch(() => {});
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);
  // Same staleness fix as the carts queue's own copy of this effect — see
  // its comment.
  useEffect(() => {
    if (!token) return;
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  useEffect(() => { if (token) liveMe.get().then((m) => { setMyName(m.name); setMyRole(m.roleName); }).catch(() => {}); }, [token]);

  const gate = useLiveGate('Sales calling — customers', session);
  if (gate) return gate;

  let list = tab === 'All' ? rows : rows.filter((r) => r.status === tab);
  if (staleOnly) list = list.filter((r) => r.isStale);
  if (appFilter !== 'all') list = list.filter((r) => r.user.lastLoginPlatform === appFilter);
  if (query.trim()) {
    const q = query.trim().toLowerCase();
    list = list.filter((r) => (r.user.name + r.user.phone).toLowerCase().includes(q));
  }
  list = [...list].sort((a, b) => (a.nextFollowUpAt ? new Date(a.nextFollowUpAt).getTime() : Infinity) - (b.nextFollowUpAt ? new Date(b.nextFollowUpAt).getTime() : Infinity));
  const tabCounts = Object.fromEntries(STATUS_TABS.map((t) => [t, t === 'All' ? rows.length : rows.filter((r) => r.status === t).length]));
  const doneCount = rows.filter((r) => r.status !== 'New').length;
  const missingProfileCount = rows.filter((r) => !r.user.city || !r.user.gender).length;

  const logCall = async (id: string, outcome: string, note: string, nextAt: string, force?: boolean) => {
    setBusyId(id);
    try {
      await liveSalesCalling.logCustomerCall(id, { outcome, note: note.trim() || undefined, nextFollowUpAt: nextAt || null, force });
      load();
    } catch (e) {
      if (e instanceof LiveApiError && e.message.includes('Called') && !force) {
        if (window.confirm(`${e.message}\n\nLog it anyway?`)) return logCall(id, outcome, note, nextAt, true);
      }
      setErr(e instanceof LiveApiError ? e.message : 'Failed to log call');
    } finally {
      setBusyId(null);
    }
  };

  const reassign = async (id: string, staffId: string) => {
    setBusyId(id);
    try {
      await liveSalesCalling.reassignCustomer(id, staffId);
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to reassign');
    } finally {
      setBusyId(null);
    }
  };

  const saveProfile = async (id: string, city: string, gender: string) => {
    setBusyId(id);
    try {
      await liveSalesCalling.updateCustomerProfile(id, { city: city || undefined, gender: gender || undefined });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to save profile');
    } finally {
      setBusyId(null);
    }
  };

  const saveAppPlatform = async (id: string, platform: 'app' | 'web') => {
    setBusyId(id);
    try {
      await liveSalesCalling.updateCustomerProfile(id, { lastLoginPlatform: platform });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to save');
    } finally {
      setBusyId(null);
    }
  };

  // Same self-service split as the Carts page's own copy — see its
  // comment. Lives here too so it's reachable from whichever queue page a
  // Sales Person happens to have open.
  const [myBacklogResult, setMyBacklogResult] = useState('');
  const splitMyBacklog = async () => {
    if (!window.confirm('Move your current open abandoned carts and customers to the rest of the team covering your city? This can\'t be undone.')) return;
    setLoading(true);
    try {
      const { carts, customers } = await liveSalesCalling.redistributeMyBacklog();
      setMyBacklogResult(`Moved ${carts} cart(s) and ${customers} customer(s) to your teammates.`);
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to split backlog');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="stack fade" style={{ maxWidth: 1000 }}>
      <LiveHeaderBar title="Customers — my queue" session={session} />
      <div className="page-hd">
        <h1 className="page-title">Customers to call</h1>
        <Tag label={`${rows.length} total`} cls="tag-amber" />
      </div>
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}

      {myProgress && (
        <div className="card" style={{ padding: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="tiny muted">This month:</span>
          <Tag label={`${myProgress.qualifyingBookings} / ${myProgress.targetAtComputation} paid bookings`} cls={myProgress.qualifyingBookings >= myProgress.targetAtComputation ? 'tag-green' : 'tag-amber'} />
          {myProgress.qualifyingBookings < myProgress.targetAtComputation && <span className="tiny muted">{myProgress.targetAtComputation - myProgress.qualifyingBookings} to go for incentive</span>}
          {myProgress.incentiveAmount > 0 && <Tag label={`₹${myProgress.incentiveAmount.toLocaleString('en-IN')} earned so far`} cls="tag-green" />}
        </div>
      )}
      {myRole === 'Sales Person' && (
        <div className="card" style={{ padding: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="tiny muted">Feeling overloaded?</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={splitMyBacklog}>Split my backlog with the team</button>
          {myBacklogResult && <span className="tiny muted">{myBacklogResult}</span>}
        </div>
      )}

      <div className="kpi-grid">
        <Kpi label="Total in queue" value={rows.length} />
        <Kpi label="Done (called at least once)" value={doneCount} />
        <Kpi label="Left to call" value={rows.length - doneCount} alert={rows.length - doneCount > 0} />
        <Kpi label="Missing city/gender" value={missingProfileCount} alert={missingProfileCount > 0} />
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {STATUS_TABS.map((t) => (
          <button key={t} type="button" className={`chip ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)}>
            {t} ({tabCounts[t]})
          </button>
        ))}
        <button type="button" className={`chip ${staleOnly ? 'on' : ''}`} onClick={() => setStaleOnly((v) => !v)}>
          Stale ({rows.filter((r) => r.isStale).length})
        </button>
        <button type="button" className={`chip ${appFilter === 'app' ? 'on' : ''}`} onClick={() => setAppFilter((v) => (v === 'app' ? 'all' : 'app'))}>
          Yes, app ({rows.filter((r) => r.user.lastLoginPlatform === 'app').length})
        </button>
        <button type="button" className={`chip ${appFilter === 'web' ? 'on' : ''}`} onClick={() => setAppFilter((v) => (v === 'web' ? 'all' : 'web'))}>
          No, web only ({rows.filter((r) => r.user.lastLoginPlatform === 'web').length})
        </button>
      </div>

      <SearchBox value={query} onChange={setQuery} placeholder="Search name, phone…" />
      {loading && <div className="tiny muted">Loading…</div>}
      {!loading && list.length === 0 && <div className="card muted small">Nothing here right now.</div>}
      {list.map((c) => (
        <div key={c.id} className="card" style={{ padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700 }}>{c.user.name || 'Unnamed'} <span className="tiny muted">· {c.user.phone}</span><CallLinks phone={c.user.phone} name={c.user.name} salesPersonName={myName} context="your Prebooze account" /></div>
              <div className="tiny muted">
                {c.user.city || <span style={{ color: 'var(--red)' }}>no city</span>}
                {' · '}
                {c.user.gender || <span style={{ color: 'var(--red)' }}>no gender</span>}
                {' · '}{c.callAttempts} call{c.callAttempts === 1 ? '' : 's'} so far
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <Tag label={c.status} cls={STATUS_COLOR[c.status] ?? 'tag-amber'} />
              {c.isStale && <Tag label="Stale" cls="tag-red" />}
              {c.nextFollowUpAt && <div className="tiny muted" style={{ marginTop: 4 }}>Callback: {formatDateTime(c.nextFollowUpAt)}</div>}
              <div><ReassignControl staffOptions={staffOptions} currentId={c.assignedTo?.id ?? null} busy={busyId === c.id} onReassign={(sid) => reassign(c.id, sid)} /></div>
            </div>
          </div>
          <CallLogHistory logs={c.callLogs} />
          {(!c.user.city || !c.user.gender) && (
            <ProfileFixForm city={c.user.city ?? ''} gender={c.user.gender ?? ''} busy={busyId === c.id} onSave={(city, gender) => saveProfile(c.id, city, gender)} />
          )}
          <AppPlatformControl lastLoginAt={c.user.lastLoginAt} lastLoginPlatform={c.user.lastLoginPlatform} busy={busyId === c.id} onSave={(platform) => saveAppPlatform(c.id, platform)} />
          <CallLogForm busy={busyId === c.id} lastOutcome={c.callLogs[0]?.outcome} onSubmit={(o, n, a) => logCall(c.id, o, n, a)} />
        </div>
      ))}
    </div>
  );
}

/** Sales Manager only — city coverage/active/targets per intern. Reassign
 * happens inline on the queue pages themselves in a later pass; this page
 * owns the roster/targets side specifically. */
export function SalesRoster() {
  const session = useLiveSession();
  const { token } = session;
  const [staff, setStaff] = useState<LiveSalesStaff[]>([]);
  const [settings, setSettings] = useState<LiveSalesSettings | null>(null);
  const [reassignLog, setReassignLog] = useState<LiveReassignmentLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cityInputs, setCityInputs] = useState<Record<string, string>>({});

  const load = () => {
    setLoading(true);
    liveSalesCalling.staff().then(setStaff).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load')).finally(() => setLoading(false));
    liveSalesCalling.getSettings().then(setSettings).catch(() => {});
    liveSalesCalling.reassignmentLog().then(setReassignLog).catch(() => {});
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);

  const saveSettings = async (patch: Partial<LiveSalesSettings>) => {
    try {
      const updated = await liveSalesCalling.updateSettings(patch);
      setSettings(updated);
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to save settings');
    }
  };

  const gate = useLiveGate('Sales roster', session);
  if (gate) return gate;

  const addCity = async (s: LiveSalesStaff) => {
    const name = (cityInputs[s.id] ?? '').trim();
    if (!name || s.salesCities.includes(name)) return;
    setBusyId(s.id);
    try {
      await liveSalesCalling.updateStaff(s.id, { salesCities: [...s.salesCities, name] });
      setCityInputs((p) => ({ ...p, [s.id]: '' }));
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to add city');
    } finally {
      setBusyId(null);
    }
  };
  const removeCity = async (s: LiveSalesStaff, city: string) => {
    setBusyId(s.id);
    try {
      await liveSalesCalling.updateStaff(s.id, { salesCities: s.salesCities.filter((c) => c !== city) });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to remove city');
    } finally {
      setBusyId(null);
    }
  };
  const toggleActive = async (s: LiveSalesStaff) => {
    setBusyId(s.id);
    try {
      await liveSalesCalling.updateStaff(s.id, { salesActive: !s.salesActive });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to update');
    } finally {
      setBusyId(null);
    }
  };
  // Lets a Manager restrict someone to just one of the two queues (e.g. a
  // new intern only ready for abandoned-cart calls, not cold customer
  // calls yet) instead of every active Sales Person always rotating into
  // both (Saket's ask, 2026-12-27).
  const toggleQueue = async (s: LiveSalesStaff, queue: 'cart' | 'customer') => {
    setBusyId(s.id);
    try {
      const next = s.salesQueues.includes(queue) ? s.salesQueues.filter((q) => q !== queue) : [...s.salesQueues, queue];
      await liveSalesCalling.updateStaff(s.id, { salesQueues: next });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to update');
    } finally {
      setBusyId(null);
    }
  };
  // On-demand rebalance — splits whatever this person currently has open
  // (both carts and customers) across everyone else covering the same
  // city right now, same rotation logic a pause triggers automatically,
  // just without needing to pause/unpause them (Saket's ask, 2026-12-27:
  // "give option to sales manager to split data of sales person...").
  const [redistributeResult, setRedistributeResult] = useState<Record<string, string>>({});
  const splitBacklog = async (s: LiveSalesStaff) => {
    setBusyId(s.id);
    try {
      const { carts, customers } = await liveSalesCalling.redistributeStaffBacklog(s.id);
      setRedistributeResult((p) => ({ ...p, [s.id]: `Moved ${carts} cart(s), ${customers} customer(s) to the rest of the team.` }));
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to split backlog');
    } finally {
      setBusyId(null);
    }
  };
  // "Share old data too, evenly" — pools and re-deals every open item
  // across everyone currently eligible for a city's queue (not just
  // moving one person's share away), so e.g. 90 existing customers split
  // 30/30/30 across 3 eligible Sales Persons (Saket's ask, 2026-12-27).
  const [rebalanceCity, setRebalanceCity] = useState('');
  const [rebalanceQueue, setRebalanceQueue] = useState<'cart' | 'customer'>('customer');
  const [rebalanceBusy, setRebalanceBusy] = useState(false);
  const [rebalanceResult, setRebalanceResult] = useState('');
  const runRebalance = async () => {
    const city = rebalanceCity.trim();
    if (!city) return;
    if (!window.confirm(`Pool every open ${rebalanceQueue === 'cart' ? 'abandoned cart' : 'customer'} currently held by anyone covering ${city}, and split it evenly across them? This can't be undone.`)) return;
    setRebalanceBusy(true);
    try {
      const { moved, perStaff } = await liveSalesCalling.rebalanceCityQueue(city, rebalanceQueue);
      const names = staff.filter((s) => s.id in perStaff).map((s) => `${s.name}: ${perStaff[s.id]}`);
      setRebalanceResult(moved === 0 ? 'Nobody is eligible for that city/queue right now.' : `Split ${moved} total — ${names.join(', ')}.`);
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to rebalance');
    } finally {
      setRebalanceBusy(false);
    }
  };
  const setTarget = async (s: LiveSalesStaff, field: 'callTarget' | 'conversionTarget', value: string) => {
    const n = value.trim() ? parseInt(value, 10) : null;
    try {
      await liveSalesCalling.updateStaff(s.id, { [field]: n });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to update target');
    }
  };
  // Unlike callTarget/conversionTarget, incentiveMonthlyTarget is never
  // null on the backend (default 50) — an emptied input just reverts to
  // whatever's already stored, rather than sending an invalid null.
  const setIncentiveTarget = async (s: LiveSalesStaff, value: string) => {
    const n = value.trim() ? parseInt(value, 10) : NaN;
    if (!Number.isFinite(n) || n < 1) return;
    try {
      await liveSalesCalling.updateStaff(s.id, { incentiveMonthlyTarget: n });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to update target');
    }
  };
  // Which real number each person is actually calling guests from — the
  // general Staff & Roles page only ever sets this once at account
  // creation, and a Sales Manager has no access to that page anyway
  // (Saket's ask, 2026-12-27: track/update it from here instead). No
  // telephony integration behind this — purely a record for the team to
  // know/confirm whose number a guest would see an incoming call from.
  const setPhone = async (s: LiveSalesStaff, value: string) => {
    try {
      await liveSalesCalling.updateStaff(s.id, { phone: value.trim() });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to update phone number');
    }
  };

  return (
    <div className="stack fade" style={{ maxWidth: 900 }}>
      <LiveHeaderBar title="Sales roster" session={session} />
      <h1 className="page-title">Sales roster</h1>
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}
      <p className="tiny muted">Add a Sales Person/Sales Manager from Staff &amp; roles first — city coverage, pause, and targets are managed here.</p>
      {loading && <div className="tiny muted">Loading…</div>}
      {!loading && staff.length === 0 && <div className="card muted small">No Sales Manager/Sales Person staff yet.</div>}
      {staff.map((s) => (
        <div key={s.id} className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}><Phone size={13} /> {s.name} <span className="tiny muted">· {s.roleName}</span></div>
              <div className="tiny muted">{s.email}</div>
              <div className="field" style={{ marginTop: 4 }}>
                <label className="tiny muted" style={{ fontSize: 10 }}>Calling number (which phone they call guests from)</label>
                <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 160 }} placeholder="e.g. +91 98765 43210" defaultValue={s.phone ?? ''} onBlur={(e) => setPhone(s, e.target.value)} />
              </div>
            </div>
            <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={s.salesActive} disabled={busyId === s.id} onChange={() => toggleActive(s)} style={{ accentColor: 'var(--green)' }} />
              Active in rotation
            </label>
          </div>
          <div>
            <div className="tiny muted" style={{ marginBottom: 4 }}>Cities covered</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
              {s.salesCities.map((c) => (
                <button key={c} type="button" className="chip on" onClick={() => removeCity(s, c)} title="Remove">{c} ×</button>
              ))}
              {s.salesCities.length === 0 && <span className="tiny muted">No cities assigned yet</span>}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input" style={{ padding: '4px 6px', fontSize: 12, width: 160 }} placeholder="Add city…"
                value={cityInputs[s.id] ?? ''}
                onChange={(e) => setCityInputs((p) => ({ ...p, [s.id]: e.target.value }))}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCity(s); } }}
              />
              <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === s.id} onClick={() => addCity(s)}>+ Add</button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <div className="field" style={{ flex: 1 }}>
              <label className="tiny muted">Call target (per day)</label>
              <input className="input" style={{ padding: '4px 6px', fontSize: 12 }} inputMode="numeric" defaultValue={s.callTarget ?? ''} onBlur={(e) => setTarget(s, 'callTarget', e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="tiny muted">Conversion target (per week)</label>
              <input className="input" style={{ padding: '4px 6px', fontSize: 12 }} inputMode="numeric" defaultValue={s.conversionTarget ?? ''} onBlur={(e) => setTarget(s, 'conversionTarget', e.target.value)} />
            </div>
          </div>
          {s.roleName === 'Sales Person' && (
            <div className="field">
              <label className="tiny muted">Incentive target (bookings/month, before 0.5-1% kicks in)</label>
              <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 120 }} inputMode="numeric" defaultValue={s.incentiveMonthlyTarget} onBlur={(e) => setIncentiveTarget(s, e.target.value)} />
            </div>
          )}
          {s.roleName === 'Sales Person' && (
            <div>
              <div className="tiny muted" style={{ marginBottom: 4 }}>Which queues they call</div>
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
                <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={s.salesQueues.includes('cart')} disabled={busyId === s.id} onChange={() => toggleQueue(s, 'cart')} style={{ accentColor: 'var(--green)' }} />
                  Abandoned carts
                </label>
                <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={s.salesQueues.includes('customer')} disabled={busyId === s.id} onChange={() => toggleQueue(s, 'customer')} style={{ accentColor: 'var(--green)' }} />
                  General customers
                </label>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === s.id} onClick={() => splitBacklog(s)}>
                  {busyId === s.id ? 'Splitting…' : 'Split their backlog now'}
                </button>
              </div>
              {redistributeResult[s.id] && <div className="tiny muted" style={{ marginTop: 4 }}>{redistributeResult[s.id]}</div>}
            </div>
          )}
        </div>
      ))}

      <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="display" style={{ fontWeight: 700 }}>Rebalance a city evenly</div>
        <p className="tiny muted">
          Pools every open item currently held by anyone covering that city's queue and splits it evenly across them — covers old backlog AND
          whatever's already come in since, not just one person's share.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field">
            <label className="tiny muted">City</label>
            <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 160 }} placeholder="e.g. Nagpur" value={rebalanceCity} onChange={(e) => setRebalanceCity(e.target.value)} />
          </div>
          <div className="field">
            <label className="tiny muted">Queue</label>
            <select className="input" style={{ padding: '4px 6px', fontSize: 12, width: 160 }} value={rebalanceQueue} onChange={(e) => setRebalanceQueue(e.target.value as 'cart' | 'customer')}>
              <option value="cart">Abandoned carts</option>
              <option value="customer">General customers</option>
            </select>
          </div>
          <button type="button" className="btn btn-pri btn-sm" disabled={rebalanceBusy || !rebalanceCity.trim()} onClick={runRebalance}>
            {rebalanceBusy ? 'Rebalancing…' : 'Rebalance evenly'}
          </button>
        </div>
        {rebalanceResult && <div className="tiny muted">{rebalanceResult}</div>}
      </div>

      {settings && (
        <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="display" style={{ fontWeight: 700 }}>Program settings</div>
          <div className="field">
            <label className="tiny muted">No-city fallback (where an unassigned guest with no city on file goes)</label>
            <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 160 }} defaultValue={settings.salesNoCityFallbackCity} onBlur={(e) => e.target.value.trim() && saveSettings({ salesNoCityFallbackCity: e.target.value.trim() })} />
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div className="field">
              <label className="tiny muted">Low incentive rate (%)</label>
              <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 90 }} inputMode="decimal" defaultValue={settings.salesIncentiveLowRate * 100} onBlur={(e) => { const n = parseFloat(e.target.value); if (Number.isFinite(n)) saveSettings({ salesIncentiveLowRate: n / 100 }); }} />
            </div>
            <div className="field">
              <label className="tiny muted">High incentive rate (%)</label>
              <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 90 }} inputMode="decimal" defaultValue={settings.salesIncentiveHighRate * 100} onBlur={(e) => { const n = parseFloat(e.target.value); if (Number.isFinite(n)) saveSettings({ salesIncentiveHighRate: n / 100 }); }} />
            </div>
            <div className="field">
              <label className="tiny muted">High-rate bracket: commission % from</label>
              <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 70 }} inputMode="numeric" defaultValue={settings.salesIncentiveBracketLow} onBlur={(e) => { const n = parseInt(e.target.value, 10); if (Number.isFinite(n)) saveSettings({ salesIncentiveBracketLow: n }); }} />
            </div>
            <div className="field">
              <label className="tiny muted">to</label>
              <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 70 }} inputMode="numeric" defaultValue={settings.salesIncentiveBracketHigh} onBlur={(e) => { const n = parseInt(e.target.value, 10); if (Number.isFinite(n)) saveSettings({ salesIncentiveBracketHigh: n }); }} />
            </div>
          </div>
          <div className="tiny muted">Example: with the defaults, an event charging 6-10% commission earns the Sales Person 1% of that commission past target; everything else earns 0.5%.</div>
        </div>
      )}

      <div className="display" style={{ fontWeight: 700, marginTop: 10 }}>Recent reassignments</div>
      {reassignLog.length === 0 && <div className="card muted small">No reassignments logged yet.</div>}
      {reassignLog.slice(0, 20).map((l) => (
        <div key={l.id} className="card" style={{ padding: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Tag label={l.targetType} cls="tag-amber" />
          <span className="tiny">{l.fromStaffName} → {l.toStaffName}</span>
          <span className="tiny muted">by {l.reassignedByName} · {formatDateTime(l.createdAt)}</span>
        </div>
      ))}
    </div>
  );
}

/** Sales Manager's performance view — the actual "reports" deliverable
 * from the original design discussion. Every number here is derived from
 * data the queue pages already write (CallLog, Cart.salesStatus,
 * CustomerOutreach.status, Booking.salesAttributedToId) — nothing
 * separately tracked, so it can never read differently from what the
 * queues themselves show. */
// <input type="month"> wants/gives "YYYY-MM"; the API wants any real date
// within that month (it only reads year+month off it) — a UTC day-1 ISO
// string is unambiguous either way.
function monthInputValue(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthInputToIso(value: string): string {
  const [y, m] = value.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toISOString();
}

/** Month-wise booking list for one Sales Person — expanded inline under
 * their dashboard card (Saket's "show bookings list month wise" ask,
 * 2026-12-22), not a separate page, since the whole point is seeing
 * exactly which bookings make up the numbers right above it. */
function MonthBookingsList({ staffId, month }: { staffId: string; month: string }) {
  const [bookings, setBookings] = useState<LiveIncentiveBooking[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setBookings(null);
    liveSalesIncentive.bookings(staffId, monthInputToIso(month)).then(setBookings).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load bookings'));
  }, [staffId, month]);

  if (err) return <div className="tiny" style={{ color: 'var(--red)' }}>{err}</div>;
  if (!bookings) return <div className="tiny muted">Loading bookings…</div>;
  if (bookings.length === 0) return <div className="tiny muted">No paid bookings this month.</div>;

  return (
    <div className="tblwrap" style={{ marginTop: 6 }}>
      <div className="thead" style={{ minWidth: 650 }}>
        <span style={{ flex: 0.6 }}>#</span>
        <span style={{ flex: 1.6 }}>Booked by</span>
        <span style={{ flex: 2 }}>Event</span>
        <span style={{ flex: 1 }}>Date</span>
        <span style={{ flex: 1 }}>Total</span>
        <span style={{ flex: 1 }}>Commission</span>
        <span style={{ flex: 1 }}>Incentive?</span>
      </div>
      {bookings.map((b, i) => (
        <div key={b.id} className="trow" style={{ minWidth: 650 }}>
          <span style={{ flex: 0.6 }} className="muted">{i + 1}</span>
          <span style={{ flex: 1.6 }}>{b.mainGuest || 'Unnamed'}<span className="tiny muted" style={{ display: 'block' }}>{b.whatsapp}</span></span>
          <span style={{ flex: 2 }}>{b.event.title}</span>
          <span style={{ flex: 1 }} className="muted">{new Date(b.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
          <span style={{ flex: 1 }}>₹{b.total.toLocaleString('en-IN')}</span>
          <span style={{ flex: 1 }}>₹{b.commission.toLocaleString('en-IN')}</span>
          <span style={{ flex: 1 }}>{b.eligible ? <Tag label={`${(b.incentiveRate * 100).toFixed(1)}%`} cls="tag-green" /> : <span className="tiny muted">within target</span>}</span>
        </div>
      ))}
    </div>
  );
}

export function SalesDashboard() {
  const session = useLiveSession();
  const { token } = session;
  const [rows, setRows] = useState<LiveSalesDashboardRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [month, setMonth] = useState(monthInputValue(new Date()));
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    liveSalesCalling.dashboard(monthInputToIso(month)).then(setRows).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load')).finally(() => setLoading(false));
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token, month]);

  const gate = useLiveGate('Sales dashboard', session);
  if (gate) return gate;

  const totalAssigned = rows.reduce((s, r) => s + r.assignedCarts + r.assignedCustomers, 0);
  const totalConverted = rows.reduce((s, r) => s + r.convertedCarts + r.convertedCustomers, 0);
  const totalRevenue = rows.reduce((s, r) => s + r.revenueAttributed, 0);

  return (
    <div className="stack fade" style={{ maxWidth: 1000 }}>
      <LiveHeaderBar title="Sales dashboard" session={session} />
      <div className="page-hd">
        <h1 className="page-title">Sales dashboard</h1>
        <input type="month" className="input" style={{ width: 160 }} value={month} max={monthInputValue(new Date())} onChange={(e) => setMonth(e.target.value)} />
      </div>
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}

      <div className="kpi-grid">
        <Kpi label="Total assigned (carts + customers)" value={totalAssigned} />
        <Kpi label="Total converted" value={totalConverted} />
        <Kpi label="Revenue attributed" value={`₹${totalRevenue.toLocaleString('en-IN')}`} />
      </div>

      {loading && <div className="tiny muted">Loading…</div>}
      {!loading && rows.length === 0 && <div className="card muted small">No Sales Person staff yet — add one from Staff &amp; roles.</div>}
      {rows.map((r) => {
        const assigned = r.assignedCarts + r.assignedCustomers;
        const contacted = r.contactedCarts + r.contactedCustomers;
        const converted = r.convertedCarts + r.convertedCustomers;
        const conversionPct = assigned ? Math.round((converted / assigned) * 100) : 0;
        return (
          <div key={r.id} className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Phone size={13} /> {r.name}
                {!r.salesActive && <Tag label="Paused" cls="tag-red" />}
              </div>
              <div className="tiny muted">{r.salesCities.join(', ') || 'no cities assigned'}</div>
            </div>

            <div className="kpi-grid">
              <Kpi label="Calls today" value={r.callTarget ? `${r.callsToday} / ${r.callTarget}` : r.callsToday} alert={!!r.callTarget && r.callsToday < r.callTarget} />
              <Kpi label="Conversions this week" value={r.conversionTarget ? `${r.conversionsThisWeek} / ${r.conversionTarget}` : r.conversionsThisWeek} alert={!!r.conversionTarget && r.conversionsThisWeek < r.conversionTarget} />
              <Kpi label="Conversion rate" value={`${conversionPct}%`} />
              <Kpi label="Revenue attributed" value={`₹${r.revenueAttributed.toLocaleString('en-IN')}`} />
            </div>

            <div className="kpi-grid">
              <Kpi label="Paid bookings this month" value={`${r.bookingsThisMonth} / ${r.incentiveMonthlyTarget}`} alert={r.bookingsThisMonth < r.incentiveMonthlyTarget} />
              <Kpi label={`Income from first ${r.incentiveMonthlyTarget} bookings`} value={`₹${r.incomeBeforeTarget.toLocaleString('en-IN')}`} />
              <Kpi label="Income after target" value={`₹${r.incomeAfterTarget.toLocaleString('en-IN')}`} />
              <Kpi label="Incentive earned this month" value={`₹${r.incentiveThisMonth.toLocaleString('en-IN')}`} />
            </div>

            <div className="tiny muted" style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <span>Carts: {r.contactedCarts}/{r.assignedCarts} contacted, {r.convertedCarts} converted</span>
              <span>Customers: {r.contactedCustomers}/{r.assignedCustomers} contacted, {r.convertedCustomers} converted</span>
              <span>{assigned - contacted} left to call overall</span>
              <span>{r.bookingsAttributed} booking{r.bookingsAttributed === 1 ? '' : 's'} attributed</span>
            </div>

            <button type="button" className="btn btn-ghost btn-sm" style={{ width: 'fit-content' }} onClick={() => setExpanded(expanded === r.id ? null : r.id)}>
              {expanded === r.id ? 'Hide' : 'Show'} this month's bookings
            </button>
            {expanded === r.id && <MonthBookingsList staffId={r.id} month={month} />}
          </div>
        );
      })}
    </div>
  );
}

function monthLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
function thisMonthIso(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

/** Finance/Admin's payout register for the sales-incentive program — every
 * month that's actually been paid, plus the current month's live (unpaid)
 * figures for every Sales Person so Finance can see what's coming due
 * without waiting for month-end. Marking paid freezes that exact number
 * against later refunds (see SalesIncentiveService's own comment) — the
 * UTR is required precisely so this register also IS the real payment
 * record, not just a reminder to go pay it elsewhere. */
export function SalesIncentiveRegister() {
  const session = useLiveSession();
  const { token } = session;
  const [paid, setPaid] = useState<LiveIncentiveMonth[]>([]);
  const [currentMonth, setCurrentMonth] = useState<LiveIncentiveMonth[]>([]);
  const [utrInputs, setUtrInputs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    liveSalesIncentive.register()
      .then((r) => { setPaid(r.paid); setCurrentMonth(r.currentMonth); })
      .catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load'))
      .finally(() => setLoading(false));
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);

  const gate = useLiveGate('Sales incentive register', session);
  if (gate) return gate;

  // Client-side only — Finance wants this in Excel/Tally for real payroll
  // processing, not just viewable in the admin panel (Saket's ask,
  // 2026-12-22). No backend endpoint needed, the data's already fetched.
  const exportCsv = () => {
    const rows = [...currentMonth.map((r) => ({ ...r, status: 'unpaid' })), ...paid.map((r) => ({ ...r, status: 'paid' }))];
    const header = ['Name', 'Month', 'Qualifying bookings', 'Target', 'Income base', 'Incentive amount', 'Status', 'UTR'];
    const lines = [header, ...rows.map((r) => [r.name ?? '', monthLabel(r.month), r.qualifyingBookings, r.targetAtComputation, r.incomeBase, r.incentiveAmount, r.status, r.paidUtr ?? ''])];
    const csv = lines.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales-incentives-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const pay = async (staffId: string) => {
    const utr = (utrInputs[staffId] ?? '').trim();
    if (!utr) { setErr('Enter the UTR/payment reference before marking paid'); return; }
    setBusyId(staffId);
    try {
      await liveSalesIncentive.markPaid(staffId, thisMonthIso(), utr);
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to mark paid');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="stack fade" style={{ maxWidth: 900 }}>
      <LiveHeaderBar title="Sales incentive payouts" session={session} />
      <div className="page-hd">
        <h1 className="page-title">Sales incentive payouts</h1>
        <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv}>Export CSV</button>
      </div>
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}
      {loading && <div className="tiny muted">Loading…</div>}

      <div className="display" style={{ fontWeight: 700 }}>This month (not yet paid)</div>
      {currentMonth.length === 0 && <div className="card muted small">Nothing due yet this month.</div>}
      {currentMonth.map((r) => (
        <div key={r.staffId} className="card" style={{ padding: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 180 }}>
            <div style={{ fontWeight: 700 }}>{r.name}</div>
            <div className="tiny muted">{r.qualifyingBookings} / {r.targetAtComputation} bookings · income base ₹{r.incomeBase.toLocaleString('en-IN')}</div>
          </div>
          <Tag label={`₹${r.incentiveAmount.toLocaleString('en-IN')}`} cls={r.incentiveAmount > 0 ? 'tag-green' : 'tag-amber'} />
          <input className="input" style={{ padding: '4px 6px', fontSize: 12, width: 160 }} placeholder="UTR / payment ref" value={utrInputs[r.staffId] ?? ''} onChange={(e) => setUtrInputs((p) => ({ ...p, [r.staffId]: e.target.value }))} />
          <button type="button" className="btn btn-pri btn-sm" disabled={busyId === r.staffId || r.incentiveAmount === 0} onClick={() => pay(r.staffId)}>
            {busyId === r.staffId ? 'Saving…' : 'Mark paid'}
          </button>
        </div>
      ))}

      <div className="display" style={{ fontWeight: 700, marginTop: 10 }}>Paid history</div>
      {paid.length === 0 && <div className="card muted small">No incentive months paid out yet.</div>}
      {paid.map((r) => (
        <div key={`${r.staffId}-${r.month}`} className="card" style={{ padding: 10, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <div style={{ fontWeight: 700 }}>{r.name} — {monthLabel(r.month)}</div>
            <div className="tiny muted">{r.qualifyingBookings} / {r.targetAtComputation} bookings · UTR {r.paidUtr}</div>
          </div>
          <Tag label={`₹${r.incentiveAmount.toLocaleString('en-IN')}`} cls="tag-green" />
        </div>
      ))}
    </div>
  );
}

/** Where a "Converted" notification's "tap to open" link actually lands —
 * deliberately NOT the real /bookings/:id page, which needs the general
 * Bookings module's own 'view' permission that Sales roles don't have
 * (clicking through used to 403 silently, showing nothing at all — real
 * bug, 2026-12-23). This view only ever resolves a booking the sales-
 * calling program itself touched, gated on the same 'Sales calling'
 * permission as the rest of this page. */
export function SalesCallingBookingDetail() {
  const { id } = useParams<{ id: string }>();
  const session = useLiveSession();
  const [booking, setBooking] = useState<LiveSalesBookingDetail | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!id || !session.token) return;
    liveSalesCalling.bookingDetail(id)
      .then(setBooking)
      .catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load booking'));
  }, [id, session.token]);

  const gate = useLiveGate('Booking detail', session);
  if (gate) return gate;

  return (
    <div className="stack fade" style={{ maxWidth: 600 }}>
      <LiveHeaderBar title="Booking detail" session={session} />
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}
      {!booking && !err && <div className="tiny muted">Loading…</div>}
      {booking && (
        <div className="card" style={{ padding: 16 }}>
          <div className="page-title" style={{ marginBottom: 4 }}>{booking.mainGuest || 'Unnamed guest'}</div>
          <div className="tiny muted" style={{ marginBottom: 10 }}>{booking.whatsapp} · Booking {booking.id}</div>
          <div className="stack" style={{ gap: 6 }}>
            <div><span className="tiny muted">Event</span><div style={{ fontWeight: 600 }}>{booking.event.title}</div></div>
            <div><span className="tiny muted">Booked on</span><div>{formatDateTime(booking.createdAt)}</div></div>
            <div><span className="tiny muted">Tickets</span><div>{booking.qty}</div></div>
            <div><span className="tiny muted">Total paid</span><div>₹{booking.total.toLocaleString('en-IN')}</div></div>
            <div><span className="tiny muted">Commission</span><div>₹{booking.commission.toLocaleString('en-IN')}</div></div>
            <div><span className="tiny muted">Status</span><div><Tag label={booking.status} cls="tag-green" /></div></div>
          </div>
        </div>
      )}
    </div>
  );
}
