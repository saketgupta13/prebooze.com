import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { catalog } from '../api';
import type { Event } from '../types';
import { fmtDate, fmtTime } from '../data/mock';
import { eventPath, venuePath } from '../lib/urls';
import { displayMinPrice, hasCurrentlyPaidTier } from '../lib/ticketTierPricing';
import { formatFromPrice } from '../lib/formatPrice';
import { useSeo } from '../lib/useSeo';
import { useTicker } from '../lib/useTicker';
import { useReveal } from '../lib/useReveal';
import { PageLoader } from '../components/Loader';
import ShareButton from '../components/ShareButton';
import {
  Calendar, MapPin, Sparkles, Flame, Music, Camera, PartyPopper, Palmtree, Ticket, ChevronDown,
} from 'lucide-react';

/** Reusable marketing landing page for a big event, separate from the real
 * /events/:slug page — meant for ad/social traffic. Admin flips
 * Event.isHypePage on; everything else here (lineup, tiers, venue photos,
 * date) reads off the same Event/Venue record EventDetail.tsx uses, so
 * there's no content to duplicate or keep in sync. Book Now CTAs go to the
 * real /events/:slug checkout. heroImageUrl is a separate, text-free
 * background (e.g. a cropped/cleaned poster) so the hero isn't cluttered
 * with the real poster's own marketing text/sponsor logos; posterUrl (full
 * branded design) stays untouched for the real event page and share cards.
 * layoutImageUrl is a distinct venue/seating-map image for its own section. */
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
      {/* Hero */}
      <div className="hype-hero">
        {heroImage && <img className="hype-hero-bg" src={heroImage} alt={event.title} loading="eager" fetchPriority="high" />}
        <div className="hype-hero-vignette" />
        <div className="hype-hero-content">
          <div className="hype-hero-inner">
            <span className="hype-eyebrow"><Sparkles size={13} /> {event.category}{event.subCategory ? ` · ${event.subCategory}` : ''}</span>
            <h1>{event.title}</h1>
            <div className="hype-meta-row">
              <span><Calendar size={16} /> {fmtDate(event.date)}, {fmtTime(event.date)}</span>
              {event.venue?.name && <span><MapPin size={16} /> {event.venue.name}</span>}
            </div>
            <div style={{ marginBottom: 20 }}>
              <ShareButton path={realEventUrl} text={`Check out ${event.title} on Prebooze 🎟️`} />
            </div>
            <div className="hype-hero-ctas">
              <Link to={realEventUrl} className="hype-cta">
                <Ticket size={18} /> Book Now{priceLabel ? ` — ${priceLabel}` : ''}
              </Link>
              {event.lineup?.length > 0 && (
                <a href="#lineup" className="hype-cta hype-cta-ghost">See Lineup</a>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Floating countdown overlapping the hero edge */}
      {countdown && (
        <div className="hype-countdown-float">
          <div className="hype-countdown-card">
            <span className="hype-countdown-label">Counting down</span>
            {(['days', 'hours', 'minutes', 'seconds'] as const).map((unit, i) => (
              <Fragment key={unit}>
                {i > 0 && <span className="hype-countdown-sep">:</span>}
                <div className="hype-countdown-cell">
                  <div className="num">{String(countdown[unit]).padStart(2, '0')}</div>
                  <div className="unit">{unit}</div>
                </div>
              </Fragment>
            ))}
          </div>
        </div>
      )}

      <Reveal><AppPromoStrip /></Reveal>

      {/* Lineup — full width */}
      {event.lineup?.length > 0 && (
        <Reveal>
          <section id="lineup" className="hype-section hype-section-pad">
            <span className="hype-kicker">Who's playing</span>
            <h2 className="hype-heading" style={{ marginBottom: 24 }}>Lineup</h2>
            <div className="hype-lineup-grid hype-lineup-grid-wide">
              {event.lineup.map((l, i) => (
                <div key={i} className="hype-lineup-card hype-lineup-card-plain">
                  <div className="hype-lineup-avatar hype-lineup-avatar-full">
                    {l.photoUrl ? <img src={l.photoUrl} alt={l.name} loading="lazy" /> : l.name.charAt(0)}
                  </div>
                  <div className="name">{l.name}</div>
                  {l.role && <div className="role">{l.role}</div>}
                </div>
              ))}
            </div>
          </section>
        </Reveal>
      )}

      {event.galleryUrls?.[0] && <BreakImage src={event.galleryUrls[0]} alt={`${event.title} crowd`} />}

      {/* Feature bullets — its own section below lineup */}
      {event.featureBullets && event.featureBullets.length > 0 && (
        <Reveal>
          <section className="hype-section hype-section-pad">
            <span className="hype-kicker">What's in store</span>
            <h2 className="hype-heading" style={{ marginBottom: 24 }}>Experience the Madness</h2>
            <div className="hype-feature-grid">
              {event.featureBullets.map((b, i) => (
                <div key={i} className="hype-feature-card">
                  <div className="hype-feature-icon">{bulletIcon(b)}</div>
                  <span>{b}</span>
                </div>
              ))}
            </div>
          </section>
        </Reveal>
      )}

      {/* Venue showcase */}
      {event.venue?.galleryUrls && event.venue.galleryUrls.length > 0 && (
        <Reveal>
          <section className="hype-section hype-section-tight">
            <span className="hype-kicker">The venue</span>
            <Link to={venuePath(event.venue.city, event.venue.id)} className="hype-venue-link">
              <h2 className="hype-heading" style={{ marginBottom: 20 }}>{event.venue.name}</h2>
            </Link>
            <div className="hype-venue-card">
              <div className="hype-venue-gallery">
                {event.venue.galleryUrls.slice(0, 6).map((url, i) => (
                  <img key={i} src={url} alt={`${event.venue?.name} photo ${i + 1}`} loading="lazy" />
                ))}
              </div>
              <div className="hype-venue-info">
                <Link to={venuePath(event.venue.city, event.venue.id)}>
                  <div className="name">{event.venue.name}</div>
                  <div className="loc">{event.venue.locality ? `${event.venue.locality}, ` : ''}{event.venue.city}</div>
                </Link>
                <Link to={realEventUrl} className="hype-cta">
                  <Ticket size={16} /> Book Now
                </Link>
              </div>
            </div>
          </section>
        </Reveal>
      )}

      {event.galleryUrls?.[1] && <BreakImage src={event.galleryUrls[1]} alt={`${event.title} atmosphere`} />}

      {/* Event layout — image left, description right */}
      {event.layoutImageUrl && (
        <Reveal>
          <section className="hype-section hype-section-tight">
            <span className="hype-kicker">Event layout</span>
            <h2 className="hype-heading" style={{ marginBottom: 20 }}>Know your way around</h2>
            <div className="hype-layout-row">
              <img className="hype-layout-image" src={event.layoutImageUrl} alt={`${event.title} venue layout`} loading="lazy" />
              <p className="hype-layout-text">{event.description}</p>
            </div>
          </section>
        </Reveal>
      )}

      {/* Know Before You Go — accordion */}
      {event.conditions?.length > 0 && (
        <Reveal>
          <section className="hype-section hype-section-tight">
            <span className="hype-kicker">Good to know</span>
            <h2 className="hype-heading" style={{ marginBottom: 20 }}>Know Before You Go</h2>
            <div className="hype-accordion">
              {event.conditions.slice(0, 10).map((c, i) => (
                <AccordionItem key={i} index={i} text={c} />
              ))}
            </div>
          </section>
        </Reveal>
      )}

      {/* FAQs — accordion */}
      {event.faqs && event.faqs.length > 0 && (
        <Reveal>
          <section className="hype-section hype-section-tight">
            <span className="hype-kicker">Questions</span>
            <h2 className="hype-heading" style={{ marginBottom: 20 }}>FAQs</h2>
            <div className="hype-accordion">
              {event.faqs.map((f, i) => (
                <FaqAccordionItem key={i} q={f.q} a={f.a} />
              ))}
            </div>
          </section>
        </Reveal>
      )}

      {event.galleryUrls?.[2] && <BreakImage src={event.galleryUrls[2]} alt={`${event.title} stage`} />}

      {/* Tiers teaser */}
      {event.tiers?.length > 0 && (
        <Reveal>
          <section className="hype-section hype-section-tight">
            <div className="hype-tiers-card">
              <div className="hype-tiers-glow" />
              <span className="hype-kicker">Tickets</span>
              <h2 className="hype-heading">Lock in your spot</h2>
              <div className="price">{priceLabel}</div>
              <div className="sub">{event.tiers.length} ticket types available — pick yours on the booking page.</div>
              <Link to={realEventUrl} className="hype-cta">
                <Ticket size={18} /> See Tickets & Book
              </Link>
            </div>
          </section>
        </Reveal>
      )}

      <Reveal><AppPromoStrip /></Reveal>

      {/* Sticky mobile CTA (hidden on desktop via CSS) */}
      <div className="hype-sticky-bar">
        <Link to={realEventUrl} className="hype-cta hype-cta-block">
          <Ticket size={18} /> Book Now{priceLabel ? ` — ${priceLabel}` : ''}
        </Link>
      </div>
    </div>
  );
}

function AccordionItem({ index, text }: { index: number; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="hype-accordion-item">
      <button className="hype-accordion-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span>{String(index + 1).padStart(2, '0')}. {text.length > 60 && !open ? `${text.slice(0, 60)}…` : text}</span>
        <ChevronDown size={18} className={`hype-accordion-chevron${open ? ' open' : ''}`} />
      </button>
    </div>
  );
}

/** Full-bleed atmosphere photo used as a visual break between sections —
 * reads off Event.galleryUrls (up to 3), no separate field needed. */
function BreakImage({ src, alt }: { src: string; alt: string }) {
  return (
    <Reveal>
      <div className="hype-break-image">
        <img src={src} alt={alt} loading="lazy" />
      </div>
    </Reveal>
  );
}

function FaqAccordionItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="hype-accordion-item">
      <button className="hype-accordion-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span>{q}</span>
        <ChevronDown size={18} className={`hype-accordion-chevron${open ? ' open' : ''}`} />
      </button>
      {open && <div className="hype-accordion-body">{a}</div>}
    </div>
  );
}

function Reveal({ children }: { children: ReactNode }) {
  const [ref, visible] = useReveal<HTMLDivElement>();
  return <div ref={ref} className={`hype-reveal${visible ? ' in' : ''}`}>{children}</div>;
}

function AppPromoStrip() {
  return (
    <div className="hype-promo-strip">
      <div className="hype-promo-inner">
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
    </div>
  );
}

/** Keyword-matched icon for a feature bullet — purely decorative/visual
 * variety, falls back to Sparkles for anything unmatched. */
function bulletIcon(bullet: string): ReactNode {
  const b = bullet.toLowerCase();
  const size = 22;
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
