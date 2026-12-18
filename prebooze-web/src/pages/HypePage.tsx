import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { catalog } from '../api';
import type { Event } from '../types';
import { fmtDate, fmtTime } from '../data/mock';
import { eventPath } from '../lib/urls';
import { displayMinPrice, hasCurrentlyPaidTier } from '../lib/ticketTierPricing';
import { formatFromPrice } from '../lib/formatPrice';
import { useSeo } from '../lib/useSeo';
import { useTicker } from '../lib/useTicker';
import { PageLoader } from '../components/Loader';
import Poster from '../components/Poster';
import { Calendar, MapPin } from 'lucide-react';

/** Reusable marketing landing page for a big event, separate from the real
 * /events/:slug page — meant for ad/social traffic. Admin flips
 * Event.isHypePage on; everything else here (lineup, tiers, venue photos,
 * date) reads off the same Event/Venue record EventDetail.tsx uses, so
 * there's no content to duplicate or keep in sync. The page's only job is
 * to funnel clicks into the real checkout at eventPath(...) — it
 * deliberately never renders the full tier picker itself. */
export default function HypePage() {
  const { slug } = useParams();
  const [event, setEvent] = useState<Event | null | undefined>(undefined);
  useTicker(1000);

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    catalog.event(slug).then((e) => {
      if (!cancelled) setEvent(e);
    }).catch(() => {
      if (!cancelled) setEvent(null);
    });
    return () => { cancelled = true; };
  }, [slug]);

  const seoImage = event?.heroVideoUrl ? undefined : (event?.posterUrl ?? undefined);
  useSeo(event?.seo, event?.title, seoImage);

  if (event === undefined) return <PageLoader />;
  if (event === null || !event.isHypePage) return <Navigate to={slug ? `/events/${slug}` : '/'} replace />;

  const city = event.venue?.city ?? event.privateCity ?? '';
  const realEventUrl = city ? eventPath(city, event.slug) : `/events/${event.slug}`;
  const minPrice = event.tiers?.length ? displayMinPrice(event.tiers, event.date) : 0;
  const priceLabel = event.tiers?.length ? formatFromPrice(minPrice, hasCurrentlyPaidTier(event.tiers, event.date)) : '';
  const eventDate = new Date(event.date);
  const msLeft = eventDate.getTime() - Date.now();
  const countdown = msLeft > 0 ? breakdownMs(msLeft) : null;
  const heroImage = event.heroVideoUrl ?? event.posterUrl ?? undefined;

  return (
    <div style={{ background: '#0a0a0a', color: '#fff', minHeight: '100vh' }}>
      {/* 1. Hero */}
      <div style={{ position: 'relative', aspectRatio: '4/5', maxHeight: '90vh', overflow: 'hidden' }}>
        <Poster hue={event.posterHue} imageUrl={heroImage} alt={event.title} eager variant="portrait" className="hype-hero-poster" />
        <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to top, #0a0a0a 5%, transparent 55%)' }} />
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '24px 20px' }}>
          <h1 style={{ fontSize: 32, fontWeight: 800, margin: '0 0 8px' }}>{event.title}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 14, opacity: 0.85, marginBottom: 16, flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><Calendar size={14} /> {fmtDate(event.date)}, {fmtTime(event.date)}</span>
            {event.venue?.name && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><MapPin size={14} /> {event.venue.name}</span>}
          </div>
          <Link to={realEventUrl} style={ctaStyle}>Book Now{priceLabel ? ` — ${priceLabel}` : ''}</Link>
        </div>
      </div>

      <AppPromoStrip />

      {/* 3. Countdown */}
      {countdown && (
        <section style={sectionStyle}>
          <h2 style={headingStyle}>Countdown to the night</h2>
          <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
            {(['days', 'hours', 'minutes', 'seconds'] as const).map((unit) => (
              <div key={unit} style={{ textAlign: 'center', background: '#161616', borderRadius: 12, padding: '14px 16px', minWidth: 64 }}>
                <div style={{ fontSize: 26, fontWeight: 800 }}>{countdown[unit]}</div>
                <div style={{ fontSize: 11, opacity: 0.6, textTransform: 'uppercase' }}>{unit}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Lineup */}
      {event.lineup?.length > 0 && (
        <section style={sectionStyle}>
          <h2 style={headingStyle}>Lineup</h2>
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {event.lineup.map((l, i) => (
              <div key={i} style={{ minWidth: 140, textAlign: 'center' }}>
                <div style={{ width: 100, height: 100, borderRadius: '50%', background: '#1f1f1f', margin: '0 auto 10px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28, fontWeight: 800 }}>
                  {l.name.charAt(0)}
                </div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>{l.name}</div>
                {l.role && <div style={{ fontSize: 12, opacity: 0.6 }}>{l.role}</div>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 5. Feature bullets */}
      {event.featureBullets && event.featureBullets.length > 0 && (
        <section style={sectionStyle}>
          <h2 style={headingStyle}>Experience the Madness</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
            {event.featureBullets.map((b, i) => (
              <div key={i} style={{ background: '#161616', borderRadius: 12, padding: '16px 14px', fontSize: 14, fontWeight: 600 }}>{b}</div>
            ))}
          </div>
        </section>
      )}

      {/* 6. Venue showcase */}
      {event.venue?.galleryUrls && event.venue.galleryUrls.length > 0 && (
        <section style={sectionStyle}>
          <h2 style={headingStyle}>{event.venue.name}</h2>
          <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 8 }}>
            {event.venue.galleryUrls.map((url, i) => (
              <img key={i} src={url} alt={`${event.venue?.name} photo ${i + 1}`} loading="lazy" style={{ width: 220, height: 160, objectFit: 'cover', borderRadius: 12, flexShrink: 0 }} />
            ))}
          </div>
        </section>
      )}

      {/* 7. Tiers teaser */}
      {event.tiers?.length > 0 && (
        <section style={sectionStyle}>
          <h2 style={headingStyle}>Tickets {priceLabel}</h2>
          <p style={{ opacity: 0.7, fontSize: 14, marginBottom: 16 }}>{event.tiers.length} ticket types available — pick yours on the booking page.</p>
          <Link to={realEventUrl} style={ctaStyle}>See Tickets & Book</Link>
        </section>
      )}

      <AppPromoStrip />

      {/* Sticky mobile CTA */}
      <div style={{ position: 'sticky', bottom: 0, padding: 14, background: '#0a0a0a', borderTop: '1px solid #222', display: 'flex', justifyContent: 'center', zIndex: 20 }}>
        <Link to={realEventUrl} style={{ ...ctaStyle, display: 'block', textAlign: 'center', width: '100%', maxWidth: 420 }}>Book Now{priceLabel ? ` — ${priceLabel}` : ''}</Link>
      </div>
    </div>
  );
}

function AppPromoStrip() {
  return (
    <div style={{ background: 'linear-gradient(90deg, #1a3d2e, #0a0a0a)', padding: '14px 20px', textAlign: 'center' }}>
      <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>Get 15% OFF on the Prebooze App — use code <span style={{ color: '#4ade80' }}>PBAPP15</span></div>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
        <a href="https://apps.apple.com/in/app/prebooze/id6830486402" style={{ display: 'inline-block' }}>
          <img src="/badges/app-store.svg" alt="Download the Prebooze app on the App Store" height={34} />
        </a>
        <a href="https://play.google.com/store/apps/details?id=com.prebooze.guest" style={{ display: 'inline-block' }}>
          <img src="/badges/google-play.svg" alt="Get the Prebooze app on Google Play" height={34} />
        </a>
      </div>
    </div>
  );
}

function breakdownMs(ms: number) {
  const totalSeconds = Math.floor(ms / 1000);
  return {
    days: Math.floor(totalSeconds / 86400),
    hours: Math.floor((totalSeconds % 86400) / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
  };
}

const sectionStyle: React.CSSProperties = { padding: '28px 20px', maxWidth: 720, margin: '0 auto' };
const headingStyle: React.CSSProperties = { fontSize: 20, fontWeight: 800, marginBottom: 16, textAlign: 'center' };
const ctaStyle: React.CSSProperties = {
  display: 'inline-block',
  background: '#4ade80',
  color: '#0a0a0a',
  fontWeight: 800,
  padding: '14px 28px',
  borderRadius: 12,
  textDecoration: 'none',
  fontSize: 15,
};
