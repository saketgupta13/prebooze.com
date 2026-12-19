import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CUSTOMER_STATUS, SearchBox, Tag } from '../components/ui';
import { liveCustomers, LiveApiError, type LiveCustomer } from '../lib/liveApi';
import { useLiveSession } from '../lib/useLiveSession';
import { useLiveGate, LiveHeaderBar } from '../components/LiveChrome';
import { useAdmin } from '../store/AdminContext';
import { CheckCircle2 } from 'lucide-react';

const TITLE = 'Customers';
const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');

// Persisted across navigation (sessionStorage, not the URL) — the "←
// Customers" back link on the detail page goes to a plain /customers with
// no query string, so URL params alone wouldn't survive that round trip.
// Session-scoped only: a fresh tab/login starts clean rather than carrying
// over a filter from days ago.
const FILTERS_KEY = 'prebooze-admin:customers-filters';
function loadSavedFilters(): { query: string; cityF: string; platformF: string; genderF: string; eventF: string; orgF: string } {
  try {
    const raw = sessionStorage.getItem(FILTERS_KEY);
    if (raw) return { query: '', cityF: 'all', platformF: 'all', genderF: 'all', eventF: 'all', orgF: 'all', ...JSON.parse(raw) };
  } catch {
    // sessionStorage unavailable (private window, etc.) — fall through to defaults
  }
  return { query: '', cityF: 'all', platformF: 'all', genderF: 'all', eventF: 'all', orgF: 'all' };
}

// Same options CustomerDetail.tsx's own edit form offers — kept identical
// so a value picked here is always one the detail page already understands.
const GENDER_OPTIONS = ['Female', 'Male', 'Non-binary', 'Prefer not to say'];

/** Real customer directory — guests only. Organizer/venue/lineup/promoter
 * accounts already have their own dedicated admin sections (Organizers,
 * Venues, Lineups, Promoters) with the role-specific fields this table
 * never showed anyway (brand, verification, payouts, etc.) — listing them
 * here too just mixed two different account types into one table with
 * neither's real detail. Segment filtering narrowed to server-side
 * 'guests' only, not a client-side tab choice. */
export default function Customers() {
  const session = useLiveSession();
  const { token } = session;
  const navigate = useNavigate();
  const { toast } = useAdmin();

  const setPlatform = (id: string, lastLoginPlatform: 'app' | 'web') => {
    setCustomers((cs) => cs.map((c) => (c.id === id ? { ...c, lastLoginPlatform } : c)));
    liveCustomers.update(id, { lastLoginPlatform }).catch((e) => {
      toast(e instanceof LiveApiError ? e.message : 'Failed to update platform');
      load();
    });
  };

  const setGender = (id: string, gender: string) => {
    setCustomers((cs) => cs.map((c) => (c.id === id ? { ...c, gender } : c)));
    liveCustomers.update(id, { gender }).catch((e) => {
      toast(e instanceof LiveApiError ? e.message : 'Failed to update gender');
      load();
    });
  };

  const setCity = (id: string, city: string) => {
    setCustomers((cs) => cs.map((c) => (c.id === id ? { ...c, city } : c)));
    liveCustomers.update(id, { city }).catch((e) => {
      toast(e instanceof LiveApiError ? e.message : 'Failed to update city');
      load();
    });
  };

  const [customers, setCustomers] = useState<LiveCustomer[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [saved] = useState(loadSavedFilters);
  const [query, setQuery] = useState(saved.query);
  const [cityF, setCityF] = useState(saved.cityF);
  const [platformF, setPlatformF] = useState(saved.platformF);
  const [genderF, setGenderF] = useState(saved.genderF);
  const [eventF, setEventF] = useState(saved.eventF);
  const [orgF, setOrgF] = useState(saved.orgF);

  useEffect(() => {
    try {
      sessionStorage.setItem(FILTERS_KEY, JSON.stringify({ query, cityF, platformF, genderF, eventF, orgF }));
    } catch {
      // sessionStorage unavailable — filters just won't survive this navigation, no crash
    }
  }, [query, cityF, platformF, genderF, eventF, orgF]);

  const load = () => {
    setLoading(true);
    setErr('');
    liveCustomers
      .list('guests')
      .then(setCustomers)
      .catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (token) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Trimmed — city is free text the guest typed themselves at signup, and a
  // stray trailing space (real data: 2 Hyderabad + 2 Nagpur rows) makes an
  // exact-match Set show the same city twice otherwise.
  const cityOptions = useMemo(() => [...new Set(customers.map((c) => c.city?.trim()).filter((c): c is string => !!c))].sort(), [customers]);
  // Scoped to the selected city (when one is picked) so the dropdown only
  // offers events/organizers real customers from that city actually booked,
  // instead of every event/organizer across the whole directory.
  const cityScoped = useMemo(() => (cityF === 'all' ? customers : customers.filter((c) => c.city?.trim() === cityF)), [customers, cityF]);
  const orgOptions = useMemo(() => [...new Set(cityScoped.flatMap((c) => c.organizers || []))].sort(), [cityScoped]);
  // Event options narrow further once an organizer is picked — only the
  // events that organizer actually ran (via eventOrgPairs, since a flat
  // events[] list can't say which event belongs to which organizer).
  const eventOptions = useMemo(() => {
    const pairs = cityScoped.flatMap((c) => c.eventOrgPairs || []);
    const relevant = orgF === 'all' ? pairs : pairs.filter((p) => p.organizer === orgF);
    return [...new Set(relevant.map((p) => p.event))].sort();
  }, [cityScoped, orgF]);

  // If the city/organizer changes and the previously-picked event/organizer
  // no longer appears in the (now scoped) options, drop it back to "all"
  // rather than silently filtering against a value the dropdown no longer shows.
  useEffect(() => {
    if (orgF !== 'all' && !orgOptions.includes(orgF)) setOrgF('all');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityF]);
  useEffect(() => {
    if (eventF !== 'all' && !eventOptions.includes(eventF)) setEventF('all');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityF, orgF]);

  const list = useMemo(() => {
    let l = customers;
    if (cityF !== 'all') l = l.filter((c) => c.city?.trim() === cityF);
    if (platformF !== 'all') l = l.filter((c) => (c.lastLoginPlatform || 'none') === platformF);
    if (genderF !== 'all') l = l.filter((c) => (c.gender || 'none') === genderF);
    if (orgF !== 'all') l = l.filter((c) => (c.organizers || []).includes(orgF));
    if (eventF !== 'all') {
      l = l.filter((c) =>
        orgF !== 'all'
          ? (c.eventOrgPairs || []).some((p) => p.event === eventF && p.organizer === orgF)
          : (c.events || []).includes(eventF),
      );
    }
    if (query.trim()) {
      const q = query.toLowerCase();
      l = l.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q));
    }
    return l;
  }, [customers, query, cityF, platformF, genderF, eventF, orgF]);

  const gate = useLiveGate(TITLE, session);
  if (gate) return gate;

  return (
    <div className="stack fade" style={{ maxWidth: 1100 }}>
      <LiveHeaderBar title={TITLE} session={session} />
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}
      {loading && <div className="tiny muted">Loading…</div>}

      <div className="page-hd">
        <h1 className="page-title">Customers</h1>
        <Link to="/customers/new" className="btn btn-pri btn-sm">+ Add customer</Link>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <SearchBox value={query} onChange={setQuery} placeholder="name / phone…" style={{ maxWidth: 340 }} />
        <select
          className="chip"
          style={{ appearance: 'none', cursor: 'pointer', background: cityF !== 'all' ? 'var(--green)' : 'var(--bg)', color: cityF !== 'all' ? 'var(--on-green)' : '#c7cbb9' }}
          value={cityF}
          onChange={(e) => setCityF(e.target.value)}
        >
          <option value="all">All cities ▾</option>
          {cityOptions.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select
          className="chip"
          style={{ appearance: 'none', cursor: 'pointer', background: platformF !== 'all' ? 'var(--green)' : 'var(--bg)', color: platformF !== 'all' ? 'var(--on-green)' : '#c7cbb9' }}
          value={platformF}
          onChange={(e) => setPlatformF(e.target.value)}
        >
          <option value="all">All platforms ▾</option>
          <option value="app">App</option>
          <option value="web">Website</option>
          <option value="none">Never logged in</option>
        </select>
        <select
          className="chip"
          style={{ appearance: 'none', cursor: 'pointer', background: genderF !== 'all' ? 'var(--green)' : 'var(--bg)', color: genderF !== 'all' ? 'var(--on-green)' : '#c7cbb9' }}
          value={genderF}
          onChange={(e) => setGenderF(e.target.value)}
        >
          <option value="all">All genders ▾</option>
          {GENDER_OPTIONS.map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
          <option value="none">Not set</option>
        </select>
        <select
          className="chip"
          style={{ appearance: 'none', cursor: 'pointer', background: eventF !== 'all' ? 'var(--green)' : 'var(--bg)', color: eventF !== 'all' ? 'var(--on-green)' : '#c7cbb9' }}
          value={eventF}
          onChange={(e) => setEventF(e.target.value)}
        >
          <option value="all">All events ▾</option>
          {eventOptions.map((e) => (
            <option key={e} value={e}>{e}</option>
          ))}
        </select>
        <select
          className="chip"
          style={{ appearance: 'none', cursor: 'pointer', background: orgF !== 'all' ? 'var(--green)' : 'var(--bg)', color: orgF !== 'all' ? 'var(--on-green)' : '#c7cbb9' }}
          value={orgF}
          onChange={(e) => setOrgF(e.target.value)}
        >
          <option value="all">All organizers ▾</option>
          {orgOptions.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
        <span className="tiny hint">
          {list.length === customers.length ? `${customers.length} customers` : `${list.length} of ${customers.length} customers`}
        </span>
      </div>

      <div className="tblwrap">
        <div className="thead" style={{ minWidth: 780 }}>
          <span style={{ flex: 1.6 }}>Guest</span>
          <span style={{ flex: 1.1 }}>Phone</span>
          <span style={{ flex: 0.8 }}>Gender</span>
          <span style={{ flex: 1 }}>City</span>
          <span style={{ flex: 1 }}>Bookings</span>
          <span style={{ flex: 1 }}>Spend</span>
          <span style={{ flex: 1 }}>Last login</span>
          <span style={{ flex: 1 }}>Status</span>
        </div>
        {list.map((c) => (
          <div key={c.id} className="trow clickable" style={{ minWidth: 780 }} onClick={() => navigate(`/customers/${c.id}`)}>
            <span style={{ flex: 1.6, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {c.name ? c.name : <span className="muted" style={{ fontWeight: 400, fontStyle: 'italic' }}>No name</span>}{' '}
              {c.verified && <CheckCircle2 size={14} style={{ color: 'var(--green)' }} />}
              {!c.name && <span className="tag" style={{ marginLeft: 6, fontWeight: 400, fontStyle: 'normal' }}>No profile</span>}
            </span>
            <span style={{ flex: 1.1 }} className="muted">{c.phone}</span>
            <span style={{ flex: 0.8 }} onClick={(e) => e.stopPropagation()}>
              <select
                className="chip"
                style={{ appearance: 'none', cursor: 'pointer', fontSize: 12, padding: '2px 6px' }}
                value={c.gender || 'none'}
                onChange={(e) => setGender(c.id, e.target.value === 'none' ? '' : e.target.value)}
              >
                <option value="none">—</option>
                {GENDER_OPTIONS.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
            </span>
            <span style={{ flex: 1 }} onClick={(e) => e.stopPropagation()}>
              <input
                className="input"
                style={{ fontSize: 12, padding: '2px 6px', width: '100%' }}
                defaultValue={c.city || ''}
                placeholder="—"
                onBlur={(e) => {
                  const city = e.target.value.trim();
                  if (city !== (c.city || '')) setCity(c.id, city);
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              />
            </span>
            <span style={{ flex: 1 }}>{c.bookings}</span>
            <span style={{ flex: 1 }}>₹{fmt(c.spend)}</span>
            <span style={{ flex: 1 }} onClick={(e) => e.stopPropagation()}>
              <select
                className="chip"
                style={{ appearance: 'none', cursor: 'pointer', fontSize: 12, padding: '2px 6px' }}
                value={c.lastLoginPlatform || 'none'}
                onChange={(e) => setPlatform(c.id, e.target.value as 'app' | 'web')}
              >
                <option value="none" disabled>—</option>
                <option value="app">App</option>
                <option value="web">Website</option>
              </select>
            </span>
            <span style={{ flex: 1 }}><Tag {...CUSTOMER_STATUS[c.status]} /></span>
          </div>
        ))}
        {list.length === 0 && !loading && <div className="trow muted">No customers match.</div>}
      </div>
      <div className="tiny hint">Click a row for the full profile: verification, booking history, WhatsApp, block.</div>
    </div>
  );
}
