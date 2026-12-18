import { useEffect, useState, type ReactNode } from 'react';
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
import {
  Calendar, MapPin, Sparkles, Flame, Music, Camera, PartyPopper, Palmtree, Ticket,
} from 'lucide-react';

/** Reusable marketing landing page for a big event, separate from the real
 * /events/:slug page — meant for ad/social traffic. Admin flips
 * Event.isHypePage on; everything else here (lineup, tiers, venue photos,
 * date) reads off the same Event/Venue record EventDetail.tsx uses, so
 * there's no content to duplicate or keep in sync. The page's only job is
 * to funnel clicks into the real checkout at eventPath(...) — it
 * deliberately never renders the full tier picker itself. heroImageUrl is a
 * separate, text-free background (e.g. a cropped/cleaned poster) so the
 * hero isn't cluttered with the real poster's own marketing text/sponsor
 * logos; posterUrl (full branded design) stays untouched for the real
 * event page and share cards. */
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

  const heroImage = event?.heroVideoUrl ?? event?.heroImageUrl ?? event?.posterUrl ?? undefined;
  useSeo(event?.seo, event?.title, heroImage);

  if (event === undefined) return <PageLoader />;
  if (event === null || !event.isHypePage) return <Navigate to={slug ? `/events/${slug}` : '/'} replace />;

  const city = event.venue?.city ?? event.privateCity ?? '';
  const realEventUrl = city ? eventPath(city, event.slug) : `/events/${event.slug}`;
  const minPrice = event.tiers?.length ? displayMinPrice(event.tiers, event.date) : 0;
  const priceLabel = event.tiers?.length ? formatFromPrice(minPrice, hasCurrentlyPaidTier(event.tiers, event.date)) : '';
  const msLeft = new Date(event.date).getTime() - Date.now();
  const countdown = msLeft > 0 ? breakdownMs(msLeft) : null;

  return (
    <div className="hype-page">
      {/* 1. Hero */}
      <div className="hype-hero">
        {heroImage && <img src={heroImage} alt={event.title} loading="eager" fetchPriority="high" />}
        <div className="hype-hero-gradient" />
        <div className="hype-hero-content">
          <h1>{event.title}</h1>
          <div className="hype-meta-row">
            <span><Calendar size={15} /> {fmtDate(event.date)}, {fmtTime(event.date)}</span>
            {event.venue?.name && <span><MapPin size={15} /> {event.venue.name}</span>}
          </div>
          <Link to={realEventUrl} className="hype-cta">
            <Ticket size={17} /> Book Now{priceLabel ? ` — ${priceLabel}` : ''}
          </Link>
        </div>
      </div>

      <AppPromoStrip />

      {/* 3. Countdown */}
      {countdown && (
        <section className="hype-section">
          <h2 className="hype-heading">Countdown to the night</h2>
          <div className="hype-countdown-row">
            {(['days', 'hours', 'minutes', 'seconds'] as const).map((unit) => (
              <div key={unit} className="hype-countdown-cell">
                <div className="num">{countdown[unit]}</div>
                <div className="unit">{unit}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Lineup */}
      {event.lineup?.length > 0 && (
        <section className="hype-section">
          <h2 className="hype-heading">Lineup</h2>
          <div className="hype-lineup-row">
            {event.lineup.map((l, i) => (
              <div key={i} className="hype-lineup-card">
                <div className="hype-lineup-avatar">{l.name.charAt(0)}</div>
                <div className="name">{l.name}</div>
                {l.role && <div className="role">{l.role}</div>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 5. Feature bullets */}
      {event.featureBullets && event.featureBullets.length > 0 && (
        <section className="hype-section">
          <h2 className="hype-heading">Experience the Madness</h2>
          <div className="hype-feature-grid">
            {event.featureBullets.map((b, i) => (
              <div key={i} className="hype-feature-card">
                {bulletIcon(b)}
                <span>{b}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 6. Venue showcase */}
      {event.venue?.galleryUrls && event.venue.galleryUrls.length > 0 && (
        <section className="hype-section">
          <h2 className="hype-heading">{event.venue.name}</h2>
          <div className="hype-venue-row">
            {event.venue.galleryUrls.map((url, i) => (
              <img key={i} src={url} alt={`${event.venue?.name} photo ${i + 1}`} loading="lazy" />
            ))}
          </div>
        </section>
      )}

      {/* 7. Tiers teaser */}
      {event.tiers?.length > 0 && (
        <section className="hype-section">
          <div className="hype-tiers-card">
            <h2 className="hype-heading" style={{ marginBottom: 0 }}>Tickets</h2>
            <div className="price">{priceLabel}</div>
            <div className="sub">{event.tiers.length} ticket types available — pick yours on the booking page.</div>
            <Link to={realEventUrl} className="hype-cta">
              <Ticket size={17} /> See Tickets & Book
            </Link>
          </div>
        </section>
      )}

      <AppPromoStrip />

      {/* Sticky mobile CTA */}
      <div className="hype-sticky-bar">
        <Link to={realEventUrl} className="hype-cta hype-cta-block">
          <Ticket size={17} /> Book Now{priceLabel ? ` — ${priceLabel}` : ''}
        </Link>
      </div>
    </div>
  );
}

function AppPromoStrip() {
  return (
    <div className="hype-promo-strip">
      <div className="hype-promo-text">
        Get 15% OFF on the Prebooze App — use code <span className="hype-promo-code">PBAPP15</span>
      </div>
      <div className="hype-promo-badges">
        <a href="https://apps.apple.com/in/app/prebooze/id6830486402">
          <img src="/badges/app-store.svg" alt="Download the Prebooze app on the App Store" height={34} />
        </a>
        <a href="https://play.google.com/store/apps/details?id=com.prebooze.guest">
          <img src="/badges/google-play.svg" alt="Get the Prebooze app on Google Play" height={34} />
        </a>
      </div>
    </div>
  );
}

/** Keyword-matched icon for a feature bullet — purely decorative/visual
 * variety, falls back to Sparkles for anything unmatched. */
function bulletIcon(bullet: string): ReactNode {
  const b = bullet.toLowerCase();
  const size = 26;
  if (b.includes('firework') || b.includes('flame') || b.includes('fire')) return <Flame size={size} />;
  if (b.includes('photo') || b.includes('zone') || b.includes('instagram')) return <Camera size={size} />;
  if (b.includes('music') || b.includes('edm') || b.includes('bollywood') || b.includes('dj')) return <Music size={size} />;
  if (b.includes('jungle') || b.includes('decor') || b.includes('décor') || b.includes('tribal') || b.includes('warrior')) return <Palmtree size={size} />;
  if (b.includes('party') || b.includes('surprise') || b.includes('production')) return <PartyPopper size={size} />;
  return <Sparkles size={size} />;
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
