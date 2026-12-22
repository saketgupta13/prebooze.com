import { useEffect, useState } from 'react';
import { Tag, SearchBox, Kpi } from '../components/ui';
import {
  liveSalesCalling, LiveApiError, SALES_CALL_OUTCOMES,
  type LiveSalesCart, type LiveSalesCustomer, type LiveSalesStaff,
} from '../lib/liveApi';
import { useLiveSession } from '../lib/useLiveSession';
import { useLiveGate, LiveHeaderBar } from '../components/LiveChrome';
import { Phone } from 'lucide-react';

// One shared outcome/status vocabulary for BOTH queues (Saket's "merge the
// status of abandoned cart and customers" ask, 2026-12-22) — a call logged
// from either page lands in the exact same bucket, same labels, same tabs.
const OUTCOME_LABELS: Record<string, string> = {
  no_answer: 'No answer', interested: 'Interested', not_interested: 'Not interested',
  will_book: 'Will book', converted: 'Converted', unreachable: 'Unreachable',
};
const STATUS_TABS = ['All', 'New', 'Contacted', 'Interested', 'Converted', 'Not interested', 'Unreachable'];
const STATUS_COLOR: Record<string, string> = {
  New: 'tag-amber', Contacted: 'tag-amber', Interested: 'tag-green',
  Converted: 'tag-green', 'Not interested': 'tag-red', Unreachable: 'tag-red',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
}

/** Shared call-log form — one real call attempt, always written to
 * CallLog (full history, see Saket's "see which call it happened on" ask),
 * never just overwriting a single "latest" field silently. Every field
 * gets the same label-row treatment (even a blank one) so the inputs
 * themselves all sit on the same baseline — the "Call back on" field used
 * to be the only one with a label, which pushed it down out of line with
 * the rest (real feedback, 2026-12-22). */
function CallLogForm({ onSubmit, busy }: {
  onSubmit: (outcome: string, note: string, nextFollowUpAt: string) => void;
  busy: boolean;
}) {
  const [outcome, setOutcome] = useState<string>(SALES_CALL_OUTCOMES[0]);
  const [note, setNote] = useState('');
  const [nextAt, setNextAt] = useState('');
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

export function SalesCallingCarts() {
  const session = useLiveSession();
  const { token } = session;
  const [allRows, setAllRows] = useState<LiveSalesCart[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('All');
  const [eventF, setEventF] = useState('all');
  const [orgF, setOrgF] = useState('all');

  const load = () => {
    setLoading(true);
    liveSalesCalling.carts().then(setAllRows).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load')).finally(() => setLoading(false));
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);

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
  if (query.trim()) {
    const q = query.trim().toLowerCase();
    list = list.filter((r) => (r.user.name + r.user.phone + r.event.title).toLowerCase().includes(q));
  }

  // Tab counts off the full LIVE set (not the event/org/search-narrowed
  // list) — the tab strip is a status breakdown of everything actually in
  // the queue right now, same "done vs left" framing as the summary row.
  const tabCounts = Object.fromEntries(STATUS_TABS.map((t) => [t, t === 'All' ? rows.length : rows.filter((r) => r.salesStatus === t).length]));
  const doneCount = rows.filter((r) => r.salesStatus !== 'New').length;

  const logCall = async (id: string, outcome: string, note: string, nextAt: string) => {
    setBusyId(id);
    try {
      await liveSalesCalling.logCartCall(id, { outcome, note: note.trim() || undefined, nextFollowUpAt: nextAt || null });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to log call');
    } finally {
      setBusyId(null);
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
              <div style={{ fontWeight: 700 }}>{c.user.name || 'Unnamed'} <span className="tiny muted">· {c.user.phone}</span></div>
              <div className="tiny muted">{c.event.title}{c.event.organizer ? ` (${c.event.organizer.brandName})` : ''} · ₹{c.total} · {c.user.city || 'no city'}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <Tag label={c.salesStatus} cls={STATUS_COLOR[c.salesStatus] ?? 'tag-amber'} />
              {c.nextFollowUpAt && <div className="tiny muted" style={{ marginTop: 4 }}>Callback: {formatDateTime(c.nextFollowUpAt)}</div>}
            </div>
          </div>
          {c.callLogs.length > 0 && (
            <div className="tiny muted" style={{ marginTop: 6 }}>
              {c.callLogs.length} call{c.callLogs.length > 1 ? 's' : ''} so far — last: {OUTCOME_LABELS[c.callLogs[0].outcome] ?? c.callLogs[0].outcome} ({formatDateTime(c.callLogs[0].calledAt)})
            </div>
          )}
          <CallLogForm busy={busyId === c.id} onSubmit={(o, n, a) => logCall(c.id, o, n, a)} />
        </div>
      ))}
    </div>
  );
}

const GENDER_OPTIONS = ['male', 'female', 'other'];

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
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('All');

  const load = () => {
    setLoading(true);
    liveSalesCalling.customers().then(setRows).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load')).finally(() => setLoading(false));
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);

  const gate = useLiveGate('Sales calling — customers', session);
  if (gate) return gate;

  let list = tab === 'All' ? rows : rows.filter((r) => r.status === tab);
  if (query.trim()) {
    const q = query.trim().toLowerCase();
    list = list.filter((r) => (r.user.name + r.user.phone).toLowerCase().includes(q));
  }
  const tabCounts = Object.fromEntries(STATUS_TABS.map((t) => [t, t === 'All' ? rows.length : rows.filter((r) => r.status === t).length]));
  const doneCount = rows.filter((r) => r.status !== 'New').length;
  const missingProfileCount = rows.filter((r) => !r.user.city || !r.user.gender).length;

  const logCall = async (id: string, outcome: string, note: string, nextAt: string) => {
    setBusyId(id);
    try {
      await liveSalesCalling.logCustomerCall(id, { outcome, note: note.trim() || undefined, nextFollowUpAt: nextAt || null });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to log call');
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

  return (
    <div className="stack fade" style={{ maxWidth: 1000 }}>
      <LiveHeaderBar title="Customers — my queue" session={session} />
      <div className="page-hd">
        <h1 className="page-title">Customers to call</h1>
        <Tag label={`${rows.length} total`} cls="tag-amber" />
      </div>
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}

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
      </div>

      <SearchBox value={query} onChange={setQuery} placeholder="Search name, phone…" />
      {loading && <div className="tiny muted">Loading…</div>}
      {!loading && list.length === 0 && <div className="card muted small">Nothing here right now.</div>}
      {list.map((c) => (
        <div key={c.id} className="card" style={{ padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700 }}>{c.user.name || 'Unnamed'} <span className="tiny muted">· {c.user.phone}</span></div>
              <div className="tiny muted">
                {c.user.city || <span style={{ color: 'var(--red)' }}>no city</span>}
                {' · '}
                {c.user.gender || <span style={{ color: 'var(--red)' }}>no gender</span>}
                {' · '}{c.callAttempts} call{c.callAttempts === 1 ? '' : 's'} so far
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <Tag label={c.status} cls={STATUS_COLOR[c.status] ?? 'tag-amber'} />
              {c.nextFollowUpAt && <div className="tiny muted" style={{ marginTop: 4 }}>Callback: {formatDateTime(c.nextFollowUpAt)}</div>}
            </div>
          </div>
          {c.callLogs.length > 0 && (
            <div className="tiny muted" style={{ marginTop: 6 }}>
              Last call: {OUTCOME_LABELS[c.callLogs[0].outcome] ?? c.callLogs[0].outcome} ({formatDateTime(c.callLogs[0].calledAt)})
            </div>
          )}
          {(!c.user.city || !c.user.gender) && (
            <ProfileFixForm city={c.user.city ?? ''} gender={c.user.gender ?? ''} busy={busyId === c.id} onSave={(city, gender) => saveProfile(c.id, city, gender)} />
          )}
          <CallLogForm busy={busyId === c.id} onSubmit={(o, n, a) => logCall(c.id, o, n, a)} />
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
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cityInputs, setCityInputs] = useState<Record<string, string>>({});

  const load = () => {
    setLoading(true);
    liveSalesCalling.staff().then(setStaff).catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load')).finally(() => setLoading(false));
  };
  useEffect(() => { if (token) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);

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
  const setTarget = async (s: LiveSalesStaff, field: 'callTarget' | 'conversionTarget', value: string) => {
    const n = value.trim() ? parseInt(value, 10) : null;
    try {
      await liveSalesCalling.updateStaff(s.id, { [field]: n });
      load();
    } catch (e) {
      setErr(e instanceof LiveApiError ? e.message : 'Failed to update target');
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
        </div>
      ))}
    </div>
  );
}
