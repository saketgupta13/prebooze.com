import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { SearchBox, Tag } from '../components/ui';
import { downloadCsv } from '../lib/csv';
import { liveBookings, liveCarts, LiveApiError, type LiveBooking, type LiveCart } from '../lib/liveApi';
import { useLiveSession } from '../lib/useLiveSession';
import { useLiveGate, LiveHeaderBar } from '../components/LiveChrome';
import { ArrowLeft, Download, ClipboardList, ShoppingCart, ArrowRight } from 'lucide-react';

const TITLE = 'Bookings';
type FilterKey = 'all' | LiveBooking['status'];

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'refund_requested', label: 'Refunds' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'refunded', label: 'Refunded' },
  { key: 'cancelled', label: 'Cancelled' },
];

const STATUS_TAG: Record<LiveBooking['status'], { label: string; cls: string }> = {
  refund_requested: { label: 'Refund req.', cls: 'tag-red' },
  confirmed: { label: 'Confirmed', cls: 'tag-green' },
  refunded: { label: 'Refunded', cls: 'tag-dim' },
  cancelled: { label: 'Cancelled', cls: '' },
};

const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');

/** Real bookings + refund queue — the mock's fee-breakdown/QR/refund drawer
 * moved to BookingDetail.tsx, this stays the searchable list + the abandoned
 * carts by event panel (now from the real CartsService, same as
 * AbandonedCarts.tsx). */
export default function Bookings() {
  const session = useLiveSession();
  const { token } = session;
  const navigate = useNavigate();
  const { eventId } = useParams();
  const [params, setParams] = useSearchParams();
  const filter = (params.get('status') as FilterKey) ?? 'all';
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [scope, setScope] = useState<'live' | 'past'>('live');

  const [bookings, setBookings] = useState<LiveBooking[]>([]);
  const [carts, setCarts] = useState<LiveCart[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const load = () => {
    setLoading(true);
    setErr('');
    Promise.all([liveBookings.list(), liveCarts.list()])
      .then(([b, c]) => {
        setBookings(b);
        setCarts(c);
      })
      .catch((e) => setErr(e instanceof LiveApiError ? e.message : 'Failed to load'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (token) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Landing on plain /bookings with no search and no explicit "view all"
  // shows the event-grouped summary first (name/date/count/revenue) rather
  // than every booking ever made flattened into one table — typing a
  // search or clicking into a specific event both fall through to the same
  // underlying booking-list view below, just scoped differently.
  const showingSummary = !eventId && !query.trim() && params.get('view') !== 'all';

  const list = useMemo(() => {
    let l = eventId ? bookings.filter((b) => b.event.id === eventId) : bookings;
    if (filter !== 'all') l = l.filter((b) => b.status === filter);
    if (query.trim()) {
      const q = query.toLowerCase();
      l = l.filter((b) => b.id.toLowerCase().includes(q) || b.mainGuest.toLowerCase().includes(q) || b.whatsapp.includes(q));
    }
    return l;
  }, [bookings, eventId, filter, query]);

  const scopedEvent = eventId ? bookings.find((b) => b.event.id === eventId)?.event : undefined;

  // Online vs offline collected, for the header when scoped to one event —
  // same real-row confirmed-only definition OrganizerService.bookingStats
  // uses, so this matches what the organizer's own web/RN dashboards show.
  const sourceSplit = useMemo(() => {
    if (!eventId) return null;
    const confirmed = bookings.filter((b) => b.event.id === eventId && b.status === 'confirmed');
    const online = confirmed.filter((b) => b.bookingSource === 'online').reduce((a, b) => a + b.total, 0);
    const offline = confirmed.filter((b) => b.bookingSource === 'offline').reduce((a, b) => a + b.total, 0);
    return { online, offline };
  }, [bookings, eventId]);

  const eventsSummary = useMemo(() => {
    const m = new Map<string, { title: string; date: string; count: number; qty: number; revenue: number }>();
    bookings.forEach((b) => {
      const cur = m.get(b.event.id) ?? { title: b.event.title, date: b.event.date, count: 0, qty: 0, revenue: 0 };
      cur.count += 1;
      cur.qty += b.qty;
      if (b.status === 'confirmed' || b.status === 'refund_requested') cur.revenue += b.total;
      m.set(b.event.id, cur);
    });
    // An event stays "Live" through its own calendar day — only moves to
    // "Past" starting the next day. A plain `date >= now` comparison was
    // flipping same-day events to Past the moment their start time ticked
    // by, hiding today's own bookings from the Live tab while the event
    // (and its gate) was still happening.
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStartMs = todayStart.getTime();
    return [...m.entries()]
      .filter(([, v]) => (scope === 'live' ? new Date(v.date).getTime() >= todayStartMs : new Date(v.date).getTime() < todayStartMs))
      .sort((a, b) => (scope === 'live' ? a[1].date.localeCompare(b[1].date) : b[1].date.localeCompare(a[1].date)));
  }, [bookings, scope]);

  const cartsByEvent = useMemo(() => {
    const m = new Map<string, { title: string; count: number; value: number }>();
    carts.forEach((c) => {
      const cur = m.get(c.eventId) ?? { title: c.eventTitle, count: 0, value: 0 };
      cur.count += 1;
      cur.value += c.amount;
      m.set(c.eventId, cur);
    });
    return [...m.entries()].sort((a, b) => b[1].value - a[1].value);
  }, [carts]);

  const gate = useLiveGate(TITLE, session);
  if (gate) return gate;

  const exportCsv = () => {
    const rows: (string | number)[][] = [
      ['ID', 'Guest', 'Phone', 'Event', 'Qty', 'Amount', 'Status'],
      ...list.map((b) => [b.id, b.mainGuest, b.whatsapp, b.event.title, b.qty, b.total, b.status]),
    ];
    // Local calendar date, not UTC (toISOString() converts first — see
    // Analytics.tsx's identical fix) — this runs in the admin's own browser.
    const today = new Date();
    const todayLabel = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    downloadCsv(`prebooze-bookings-${todayLabel}.csv`, rows);
  };

  const cartsTotalValue = carts.reduce((a, c) => a + c.amount, 0);

  return (
    <div className="stack fade" style={{ maxWidth: 1100 }}>
      <LiveHeaderBar title={TITLE} session={session} />
      {err && <div className="card" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>{err}</div>}
      {loading && <div className="tiny muted">Loading…</div>}

      {eventId && <Link to="/bookings" style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 4 }}><ArrowLeft size={13} /> All events</Link>}
      <div className="page-hd">
        <h1 className="page-title">{eventId ? (scopedEvent?.title ?? 'Bookings') : 'Bookings'}</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          {!showingSummary && <button className="btn btn-ghost" onClick={exportCsv} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Download size={14} /> Export CSV</button>}
          <Link to="/bookings/new" className="btn btn-pri">+ Manual booking</Link>
        </div>
      </div>

      {sourceSplit && (sourceSplit.online > 0 || sourceSplit.offline > 0) && (
        <div className="tiny muted" style={{ marginBottom: 10 }}>
          Collected online: <strong>₹{fmt(sourceSplit.online)}</strong> · Collected offline (organizer held cash/UPI directly): <strong>₹{fmt(sourceSplit.offline)}</strong>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <SearchBox value={query} onChange={setQuery} placeholder="booking id / phone / name…" style={{ flex: 1, minWidth: 180 }} />
        {!eventId && !query.trim() && (
          <Link to={showingSummary ? '/bookings?view=all' : '/bookings'} className={`chip ${!showingSummary ? 'on' : ''}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {showingSummary ? <><ClipboardList size={13} /> All bookings</> : <><ArrowLeft size={13} /> Back to events</>}
          </Link>
        )}
        {!showingSummary && FILTERS.map((f) => (
          <button
            key={f.key}
            className={`chip ${filter === f.key ? 'on' : ''}`}
            onClick={() => setParams(f.key === 'all' ? {} : { status: f.key })}
          >
            {f.label}
          </button>
        ))}
      </div>

      {showingSummary ? (
        <div className="tblwrap">
          <div className="tabs" style={{ padding: '10px 16px 0' }}>
            <button className={scope === 'live' ? 'on' : ''} onClick={() => setScope('live')}>Live</button>
            <button className={scope === 'past' ? 'on' : ''} onClick={() => setScope('past')}>Past</button>
          </div>
          <div className="thead" style={{ minWidth: 480 }}>
            <span style={{ flex: 2 }}>Event</span>
            <span style={{ flex: 1 }}>Date</span>
            <span style={{ flex: 1 }}>Bookings</span>
            <span style={{ flex: 1 }}>Revenue</span>
          </div>
          {eventsSummary.map(([id, v]) => (
            <div key={id} className="trow clickable" style={{ minWidth: 480 }} onClick={() => navigate(`/bookings/event/${encodeURIComponent(id)}`)}>
              <span style={{ flex: 2, fontWeight: 700 }}>{v.title}</span>
              <span style={{ flex: 1 }} className="muted small">{new Date(v.date).toLocaleDateString('en-IN')}</span>
              <span style={{ flex: 1 }}>{v.count} · {v.qty} tix</span>
              <span style={{ flex: 1 }} className="green">₹{fmt(v.revenue)}</span>
            </div>
          ))}
          {eventsSummary.length === 0 && !loading && <div className="trow muted">No {scope} events with bookings.</div>}
        </div>
      ) : (
        <>
          <div className="tblwrap">
            <div className="thead" style={{ minWidth: 620 }}>
              <span style={{ flex: 1 }}>#ID</span>
              <span style={{ flex: 1.5 }}>Guest</span>
              <span style={{ flex: 1.6 }}>Event</span>
              <span style={{ flex: 0.9 }}>Qty · Amount</span>
              <span style={{ flex: 0.9 }}>Source</span>
              <span style={{ flex: 0.9 }}>Status</span>
            </div>
            {list.map((b) => (
              <div
                key={b.id}
                className="trow clickable"
                style={{ minWidth: 620, background: b.status === 'refund_requested' ? 'rgba(255,107,94,.06)' : undefined }}
                onClick={() => navigate(`/bookings/${encodeURIComponent(b.id)}`)}
              >
                <span style={{ flex: 1, fontWeight: 700 }}>{b.id}</span>
                <span style={{ flex: 1.5 }}>{b.mainGuest} · {b.whatsapp}</span>
                <span style={{ flex: 1.6 }} className="muted">{b.event.title}</span>
                <span style={{ flex: 0.9 }}>{b.qty} · ₹{fmt(b.total)}</span>
                <span style={{ flex: 0.9 }} className="tiny muted">
                  {b.bookingSource === 'offline'
                    ? (b.offlinePaymentMode === 'self_collected' ? 'Offline · Cash' : 'Offline · Link')
                    : 'Online'}
                </span>
                <span style={{ flex: 0.9, display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
                  <Tag {...STATUS_TAG[b.status]} />
                  {b.status === 'refunded' && b.refundGatewayState === 'INITIATED' && (
                    <span className="tiny" style={{ color: 'var(--amber, #d9a441)' }} title="Refund sent to the gateway but not yet confirmed complete — open this booking to check its real status">
                      ⏳ unconfirmed
                    </span>
                  )}
                  {b.refundFailedAt && b.refundGatewayState !== 'INITIATED' && b.refundGatewayState !== 'COMPLETED' && (
                    <span className="tiny" style={{ color: 'var(--red)' }} title="The gateway refund attempt failed — open this booking to retry">
                      ⚠ refund failed
                    </span>
                  )}
                </span>
              </div>
            ))}
            {list.length === 0 && !loading && <div className="trow muted">No bookings match.</div>}
          </div>
          <div className="tiny hint">Click a row for the fee breakdown, QR resend and refund actions.</div>
        </>
      )}

      {/* Abandoned carts — event-wise */}
      {cartsByEvent.length > 0 && (
        <div className="tblwrap">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid rgba(139,195,74,.15)', flexWrap: 'wrap', gap: 6 }}>
            <span className="display" style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}><ShoppingCart size={16} /> Abandoned carts by event</span>
            <span className="small muted">{carts.length} open · ₹{fmt(cartsTotalValue)} recoverable · <Link to="/abandoned" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>recover <ArrowRight size={12} /></Link></span>
          </div>
          <div className="thead" style={{ minWidth: 480 }}>
            <span style={{ flex: 2 }}>Event</span>
            <span style={{ flex: 1 }}>Carts</span>
            <span style={{ flex: 1 }}>Recoverable</span>
          </div>
          {cartsByEvent.map(([id, v]) => (
            <Link key={id} to="/abandoned" className="trow clickable" style={{ minWidth: 480, textDecoration: 'none' }}>
              <span style={{ flex: 2, fontWeight: 700 }}>{v.title}</span>
              <span style={{ flex: 1 }}>{v.count}</span>
              <span style={{ flex: 1 }} className="green">₹{fmt(v.value)}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
