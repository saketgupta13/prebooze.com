export type EventStatus = 'approved' | 'pending' | 'rejected' | 'draft';

export interface TicketTier {
  id: string;
  name: string;
  price: number;
  quantity: number;
  sold: number;
  includes: string[];
  description?: string;
  // Portion of `price` redeemable inside the venue — 0 = none. Purely
  // informational; Prebooze doesn't track in-app redemption.
  coverCharge?: number;
  coverChargeNote?: string;
  // Time-limited free entry — only meaningful when price is 0. See
  // lib/ticketTierPricing.ts for the effective-price/window-state
  // calculation (mirrors PromoterConfig.cutoff's formula). Both undefined =
  // an ordinary tier, unaffected by any of this.
  freeCutoff?: string; // "HH:MM" on the event's own night
  lateFeePrice?: number; // charged once freeCutoff + grace has passed
}

export interface LineupItem {
  name: string;
  role: 'Opening DJ' | 'Headline artist' | 'Sponsor' | 'Promoter' | string;
  // Only meaningful when `name` doesn't match a registered Lineup profile —
  // lets the organizer credit someone not yet on Prebooze with a real,
  // clickable link instead of dead plain text. Once that person actually
  // registers, findLineup() matching them by name takes over automatically
  // and this is ignored — see EventDetail.tsx's lineup section.
  instagramUrl?: string;
  // Real photo for lineup-heavy marketing surfaces (HypePage.tsx) — optional,
  // falls back to an initial-letter avatar when unset. Lives inside this
  // Json blob rather than a new Prisma column since LineupItem has none.
  photoUrl?: string;
}

export interface PartyRule {
  title: string;
  body: string;
}

export interface Event {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: string;
  subCategory?: string;
  ageLimit: string;
  tags: string[];
  date: string; // ISO
  durationHrs: number;
  // Optional — for a multi-day series (a workshop running daily over N
  // days), `date` stays the first session's start but the event only
  // counts as "over" once seriesEndDate passes — see isEventOver in
  // data/mock.ts. Null means a normal single-day/single-session event.
  seriesEndDate?: string | null;
  // Optional — a private-address event (organizer keeps the exact venue
  // off the platform, tells booked guests themselves) has no venueId at
  // all; privateCity/privateLocality are set instead and that's all guests
  // ever see. Exactly one of the two modes is set, never both.
  venueId?: string | null;
  privateCity?: string | null;
  privateLocality?: string | null;
  // Optional as of venue-hosted events — null/undefined when a venue is
  // hosting solo (hostedByVenue true, no collaborating organizer picked).
  // Still always set for every event created the normal organizer way.
  organizerId?: string | null;
  // Real, registered co-organizers — raw ids (organizer-console reads of an
  // event this org owns or collaborates on) and/or resolved public objects
  // (guest-facing reads, for the "in collaboration with" link). Never both
  // populated from the same fetch; check whichever one the calling
  // endpoint actually returns. A collaborator gets full access to this one
  // event only — see OrganizerService.canAccessEvent.
  collaboratorOrganizerIds?: string[];
  collaborators?: Organizer[];
  // true = venue is the actual host/owner of this event (see venueId),
  // not just a booked location an organizer picked. Absent/false for
  // every event created the normal organizer way.
  hostedByVenue?: boolean;
  status: EventStatus;
  rejectionReason?: string;
  rejectedSections?: string[];
  // Private-address only — real address + Google Maps link, revealed to
  // confirmed guests via WhatsApp ~3h before the event, not shown publicly.
  exactAddress?: string | null;
  mapLink?: string | null;
  locationSentAt?: string | null;
  // Third venue mode — a real, public venue not yet a Prebooze partner. See
  // organizer.service.ts's Event.unlistedVenueName schema comment.
  unlistedVenueName?: string | null;
  unlistedVenueCity?: string | null;
  unlistedVenueAddress?: string | null;
  unlistedVenueInstagramUrl?: string | null;
  // Display-only co-host credits — see Event.freeTextCollaborators's own
  // schema comment for why this is separate from collaboratorOrganizerIds.
  freeTextCollaborators?: { name: string; instagramUrl?: string }[];
  conditions: string[];
  rules: PartyRule[];
  lineup: LineupItem[];
  tiers: TicketTier[];
  posterHue: number;
  seo?: { title: string; description: string; slug: string; keywords: string };
  promoterConfig?: PromoterConfig;
  // postUrl/storyUrl are the real, persisted upload URLs (admin's real
  // event editor); post/postDataUrl/story/storyDataUrl are the older
  // organizer-console mock's local-only base64 fields — kept alongside
  // rather than replaced, since that flow isn't wired to the real API yet.
  socialBanners?: { post?: boolean; postDataUrl?: string; story?: boolean; storyDataUrl?: string; postUrl?: string; storyUrl?: string }; // 1:1 + 9:16 banners
  bannerDataUrl?: string; // mock-only portrait 3:4 banner (organizer console draft, not real)
  galleryDataUrls?: string[]; // mock-only gallery photos (organizer console draft, not real)
  // Real, persisted media (admin's real event editor — see BACKEND.md):
  posterUrl?: string | null; // real poster image, shown on guest cards & the event page
  galleryUrls?: string[]; // real gallery photos, up to 6
  teaserVideoUrl?: string | null; // real short vertical teaser reel
  // Hype page (admin toggle) — see HypePage.tsx and the Event.isHypePage
  // schema comment on the backend. heroVideoUrl falls back to posterUrl.
  isHypePage?: boolean;
  heroVideoUrl?: string | null;
  heroImageUrl?: string | null;
  layoutImageUrl?: string | null;
  faqs?: { q: string; a: string }[];
  featureBullets?: string[];
  // The real catalog API (GET /events, GET /events/:slug) embeds the full
  // venue/organizer objects directly on the event — only present when the
  // event came from a real fetch, not the local mock store.
  venue?: Venue;
  organizer?: Organizer;
  minPrice?: number;
  // Admin-negotiated per-event platform take-rate — set exclusively by an
  // admin (see PATCH /organizer/:id/commission), read-only everywhere else
  // including here. null/undefined = not set yet.
  commission?: number | null;
  // Real recency signal from GET /events/:slug only (not the list endpoint)
  // — "3 booked today", falling back to "this week" when today is empty,
  // null/undefined when there's been no real activity in either window.
  recentActivity?: { count: number; window: 'today' | 'week' } | null;
}

export interface PromoterConfig {
  enabled: boolean;
  cap: number;            // total free-entry passes across all promoters
  cutoff: string;         // free entry valid before this time, e.g. "01:00"
  allowedPromoters: string[]; // promoter slugs the organizer allows on this event at all
  // Subset of allowedPromoters with Guest list (free-entry) mode on.
  // Missing (events saved before this field existed) defaults to every
  // allowedPromoters entry — see CreateEvent.tsx / BookingsService.
  guestListPromoters?: string[];
  perHeadPayout: boolean;
  perHeadAmount: number;  // ₹ paid to promoter per verified arrival — only for guestListPromoters
  allowTeams: boolean;
  // Individually negotiated with each promoter — not one flat rate for the
  // whole event. slug -> % (0-100) of the base ticket price, added on top
  // as a guest-funded markup for any paid booking attributed to that
  // promoter's ref (see BookingsService.priceHold). A promoter can be in
  // guestListPromoters (free-list only) without an entry here, or have
  // both — the two modes are independent, picked per promoter.
  revenueShare?: Record<string, number>;
}

export type VenueDayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type VenueDayTiming = { open: string; close: string; closed: boolean };
export type VenueTimingsByDay = Partial<Record<VenueDayKey, VenueDayTiming>>;

export interface Venue {
  id: string;
  name: string;
  verified: boolean;
  type: string;
  locality: string;
  city: string;
  state?: string | null;
  country?: string | null;
  pincode?: string | null;
  /** Set when the owner has requested a city change still awaiting admin
   * approval (VenueService.updateListing gates city edits) — city itself
   * stays unchanged until an admin approves it. */
  pendingCity?: string | null;
  address: string;
  capacity: number;
  rating: number;
  reviewCount?: number; // real, aggregated from VenueReview — absent on offline-mode mock seed data
  followers: number;
  amenities: string[];
  about: string;
  timings?: string; // legacy free-text ("Wed–Sun · 8 PM – 2 AM") — display fallback for venues never re-saved since timingsByDay shipped
  timingsByDay?: VenueTimingsByDay | null;
  photoHue: number;
  galleryUrls?: string[]; // real, uploaded via POST /venue/upload
  logoUrl?: string | null; // real, uploaded via POST /venue/upload — same role as Organizer.logoUrl
  socialLinks?: { instagram?: string; facebook?: string; other?: string[] }; // public — same shape as Organizer.socialLinks
  contactPerson?: string; // admin/venue-owner only — never in the public catalog select
  contactPersonPhone?: string;
  // Payout bank details, only meaningful once hostingEnabled — same shape as
  // Organizer's, only ever present on the real GET /venue/listing self-serve
  // response, never on the public catalog.
  bankLast4?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  accountHolderName?: string | null;
  ifsc?: string | null;
}

export interface Organizer {
  id: string;
  brandName: string;
  username: string;
  verified: boolean;
  city: string;
  since: string;
  createdAt?: string; // real signup timestamp — since is year-only, this is what gives "Joined" a real month
  rating: number;
  reviewCount: number;
  eventsHosted: number;
  followers: number;
  following: number;
  about: string;
  logoHue: number;
  logoUrl?: string | null; // real, uploaded logo — public, same as the public catalog's photoHue/galleryUrls pattern
  country?: string;
  state?: string;
  pincode?: string;
  socialLinks?: { instagram?: string; facebook?: string; other?: string[] }; // public — real handles, shown on the profile
  // Business/compliance fields — only present on the real GET /organizer/me
  // self-serve response, never on the public catalog (GET /organizers).
  contact?: string;
  contactPerson?: string;
  phone?: string;
  eventTypes?: string;
}

// A bank account + business identity an organizer can withdraw to — plural,
// self-serve, no admin review. See GET/POST /organizer/payment-profiles.
// GSTIN/PAN/bank details live here now, not on Organizer.
export interface PaymentProfile {
  id: string;
  organizerId: string;
  isDefault: boolean;
  legalName: string;
  businessAddress: string;
  country?: string | null;
  state?: string | null;
  city?: string | null;
  pincode?: string | null;
  bankAccountNumber: string;
  bankLast4: string;
  accountHolderName: string;
  ifsc: string;
  branch?: string | null;
  pan: string;
  gstin?: string | null;
  noGst: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PromoterProfile {
  id: string;
  slug: string;
  name: string;
  verified: boolean;
  city: string;
  state?: string | null;
  country?: string | null;
  pincode?: string | null;
  bio: string;
  links: string[];
  followers: number;
  eventsPromoted: number;
  guestsBrought: number;
  showRate: number;
  hue: number;
  logoUrl?: string | null;
}

export interface LineupProfile {
  id: string;
  slug: string;
  name: string;
  category: string;
  verified: boolean;
  city: string;
  state?: string | null;
  country?: string | null;
  pincode?: string | null;
  bio: string;
  logoUrl?: string | null;
  links: string[];
  followers: number;
  eventsPlayed: number;
  hue: number;
  emoji: string;
}

/** A paid featured placement — surfaces an item first in its own slider/directory. */
export interface Featured {
  id: string;
  type: 'event' | 'organizer' | 'promoter' | 'lineup' | 'venue';
  refId: string; // event id | organizer id | promoter slug | lineup slug | venue id
  city: string;
  status: 'pending' | 'active' | 'rejected' | 'expired';
  billing: 'per_event' | 'monthly';
  amount: number;
  createdAt: string;
  expiresAt: string;
  paid?: boolean;
}

/** A standing Razorpay Subscription (real e-mandate) behind an
 * auto-renewing Featured placement — organizer/promoter/lineup/venue only,
 * never 'event'. Same status shape as RoleSubscription. */
export interface FeaturedSubscription {
  id: string;
  type: 'organizer' | 'promoter' | 'lineup' | 'venue';
  refId: string;
  city: string;
  amount: number;
  status: 'created' | 'authenticated' | 'active' | 'pending' | 'halted' | 'cancelled' | 'completed' | 'expired';
  shortUrl: string | null;
  currentStart: string | null;
  currentEnd: string | null;
  paidCount: number;
}

/** One paid marketing (Meta ad campaign) arrangement — either a one-time
 * per-event purchase, or a billed period generated by a MarketingSubscription
 * (isSubscriptionPeriod true, periodStart/periodEnd set). Deliberately never
 * carries the real Meta ad spend or Prebooze's margin — only what was paid. */
export interface MarketingOrder {
  id: string;
  // 'ads' (Meta Ads, the original product) | 'banner' | 'reel' — see
  // MarketingService's own doc comment on MarketingOrder.productType.
  productType: 'ads' | 'banner' | 'reel';
  eventId: string | null;
  eventTitle: string | null;
  amount: number;
  // 0 whenever GST isn't enabled — real GSTIN activated 2026-09-21. `total`
  // (amount+gstAmount) is what was actually charged; `amount` keeps its
  // original pre-GST meaning (the base rate) for anything still reading it.
  gstPct: number;
  gstAmount: number;
  total: number;
  status: 'pending' | 'active' | 'rejected' | 'expired';
  // Forward-only progress while status is 'pending' — null once it's no
  // longer pending (see MarketingService.toPublicOrder's own comment).
  pipelineStatus: 'requested' | 'received' | 'initiated' | 'processed' | null;
  createdAt: string;
  isSubscriptionPeriod: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  rejectionReason: string | null;
  // Both only set once status is 'active' — never margin or real spend, see
  // MarketingService.toPublicOrder's own doc comment.
  metaCampaignId: string | null;
  adPerformance: { impressions: number; reach: number; clicks: number; ctr: number } | null;
  // 'banner'/'reel' orders only.
  days: 3 | 7 | 15 | 30 | null;
  endDate: string | null;
}

export interface PlacementRates { day3: number; day7: number; day15: number; day30: number; gstPct: number; }

/** A standing Razorpay Subscription funding ad marketing across all of an
 * organizer's/venue's events for a rolling 30-day window. */
export interface MarketingSubscription {
  id: string;
  amountPerCycle: number;
  status: 'created' | 'authenticated' | 'active' | 'pending' | 'halted' | 'cancelled' | 'completed' | 'expired';
  currentStart: string | null;
  currentEnd: string | null;
  paidCount: number;
  shortUrl: string | null;
}

export interface MarketingRates { perEvent: number; day7: number; day15: number; monthly: number; gstPct: number; }

/** Redacted on-site funnel data for one event with an active/completed paid
 * marketing arrangement — see MarketingService.analyticsFor. No revenue,
 * commission, or promoter figures; only what's needed to show "how is my
 * event performing." */
export interface MarketingAnalytics {
  stages: { type: string; sessions: number }[];
  totalEvents: number;
  daily: { date: string; viewed: number; completed: number }[];
  devices: { label: string; sessions: number }[];
  browsers: { label: string; sessions: number }[];
  operatingSystems: { label: string; sessions: number }[];
  trafficSources: { label: string; sessions: number }[];
  campaigns: { label: string; sessions: number }[];
  geographies: { label: string; sessions: number }[];
  regions: { label: string; sessions: number }[];
  adPlatforms: { label: string; sessions: number }[];
  visitorType: { label: string; sessions: number }[];
  heatmap: { weekday: number; hour: number; sessions: number }[];
  paymentFailures: { reason: string; count: number }[];
  // Real Meta ad numbers — non-monetary only (never spend, see this
  // field's own backend doc comment on why). Null when no campaign id is
  // set yet, or Meta's API call failed — the section just doesn't render.
  adPerformance: { impressions: number; reach: number; clicks: number; ctr: number } | null;
  isPeriodCovered?: boolean;
}

/** Same shape as MarketingAnalytics, aggregated across every event a 30-day
 * plan covers rather than one specific event. */
export interface MarketingPeriodAnalytics extends MarketingAnalytics {
  periodEnd: string | null;
  events: { id: string; title: string }[];
}

/** A followable guest — the social graph behind "Who's going". */
export interface Person {
  id: string;
  name: string;
  username: string; // handle for /u/:username
  city: string;
  avatarHue: number;
  avatarUrl?: string;
  bio?: string;
  verified?: boolean;
  followers: number;    // aggregate follower count
  follows?: string[];   // person ids this person follows (social graph)
  // Real upcoming events this person has a confirmed booking for, gated by
  // their own attendanceVisibility (off/followers/public) — only populated
  // on GET /people (the directory listing), used to compute "N going" and
  // "N in common" client-side against the viewer's own bookings/interested.
  going?: { id: string; slug: string; title: string }[];
}

/** Real GET /people/:username response — a genuine User row (not the
 * seeded Person directory table Home.tsx's slider still reads). followers/
 * following are the real, full Person-shaped lists (not just a count) so
 * PersonProfile.tsx can compute mutuals/social-proof client-side by
 * intersecting with the viewer's own `following` from AppContext. */
export interface PersonDetail {
  id: string;
  name: string;
  username: string;
  city: string;
  bio?: string;
  avatarUrl?: string;
  avatarHue: number;
  verified: boolean;
  followers: Person[];
  following: Person[];
  going: Event[];
  past: Event[];
  interested: Event[];
}

/** One person's relationship to one event. */
export interface AttendanceRecord {
  personId: string;
  eventId: string;
  status: 'going' | 'interested';
}

export interface Review {
  id: string;
  author: string;
  rating: number;
  eventTitle: string;
  text: string;
}

/** Every role a guest can leave a review on — guests themselves are never reviewable. */
export type ReviewTargetType = 'organizer' | 'promoter' | 'venue' | 'lineup';

export interface BookingGuest {
  name: string;
  checkedIn: boolean;
  gender?: string;
  whatsapp?: string;
}

export interface Booking {
  id: string; // #TKT-xxxxx
  eventId: string;
  tierId: string;
  tierName: string;
  qty: number;
  subtotal: number;
  fee: number;
  discount: number;
  total: number;
  // Locked in at purchase from the tier(s)' own coverCharge * qty — see
  // TicketTier.coverCharge for what this represents.
  coverCharge?: number;
  // Mutually exclusive: self-checkout (Razorpay) sets paymentId and never
  // paymentMethod; staff-recorded manual/comp bookings are the reverse.
  paymentId?: string;
  paymentMethod?: string;
  couponCode?: string;
  status: 'confirmed' | 'cancelled' | 'refunded' | 'refund_requested';
  guests: BookingGuest[];
  mainGuest: string;
  whatsapp: string;
  createdAt: string;
  promoterRef?: string; // promoter slug credited with this sale (affiliate commission)
  promoterName?: string; // resolved server-side from promoterRef — present only where the API attaches it (e.g. checkIn())
  event?: Event; // embedded event+venue — present on real (live-backend) bookings only
  qrToken?: string;
  // Set only for an organizer-created walk-up/gate booking (see
  // BookingsService.createOfflineBookingSelfCollected/PaymentLink) —
  // 'self_collected' means the organizer already held the guest's cash/UPI
  // directly, so Prebooze never touched that money and can't refund it.
  bookingSource?: 'online' | 'offline';
  offlinePaymentMode?: 'self_collected' | 'payment_link';
}

export interface Coupon {
  id: string;
  code: string;
  type: 'percent' | 'flat';
  value: number;
  maxDiscount?: number;
  usageLimit: number;
  used: number;
  perUserLimit: number;
  eventScope: string; // 'all' or event title
  validTill: string;
  firstTimeOnly: boolean;
  status: 'active' | 'paused';
  gender?: 'all' | 'women' | 'men' | 'other';
  description?: string;
}

export interface Invoice {
  id: string;
  number: string;
  type: 'booking' | 'featured' | 'marketing';
  refId: string;
  role: 'guest' | 'organizer' | 'promoter' | 'venue' | 'lineup';
  payerName: string;
  payerEmail?: string | null;
  payerPhone?: string | null;
  city?: string | null;
  description: string;
  subtotal: number;
  gstPct: number;
  gstAmount: number;
  total: number;
  status: 'issued' | 'void';
  issuedAt: string;
  lastSentAt?: string | null;
}

export interface Payout {
  date: string;
  event: string;
  amount: number;
  status: 'paid' | 'processing';
}

export interface Attendee {
  bookingId: string;
  name: string;
  phone: string;
  tickets: string;
  qty: number;
  status: 'checked-in' | 'confirmed' | 'refunded';
}

/** Per-platform profile links — a guest can fill in as many as they like. */
export interface SocialLinks {
  instagram?: string;
  x?: string;
  facebook?: string;
  youtube?: string;
  linkedin?: string;
  snapchat?: string;
  tiktok?: string;
}
export const SOCIAL_PLATFORMS: { key: keyof SocialLinks; label: string; placeholder: string }[] = [
  { key: 'instagram', label: 'Instagram', placeholder: 'instagram.com/username' },
  { key: 'x', label: 'X (Twitter)', placeholder: 'x.com/username' },
  { key: 'facebook', label: 'Facebook', placeholder: 'facebook.com/username' },
  { key: 'youtube', label: 'YouTube', placeholder: 'youtube.com/@username' },
  { key: 'linkedin', label: 'LinkedIn', placeholder: 'linkedin.com/in/username' },
  { key: 'snapchat', label: 'Snapchat', placeholder: 'snapchat.com/add/username' },
  { key: 'tiktok', label: 'TikTok', placeholder: 'tiktok.com/@username' },
];

export interface User {
  phone: string;
  name: string;
  username: string;
  email: string;
  city: string;
  state?: string;
  country?: string;
  pincode?: string;
  avatarUrl?: string;
  dob: string;
  // Never directly editable — self-declared at checkout for an 18+/21+
  // event, or auto-computed the moment a real dob is saved (which always
  // wins once it exists). Absent until either of those happens.
  age?: number;
  gender: string;
  profession: string;
  languages: string;
  bio: string;
  socials: string; // legacy free-text field, superseded by socialLinks
  socialLinks: SocialLinks;
  interests: string[];
  phoneVerified: boolean;
  idVerified: boolean;
  profilePct: number;
  joined: string;
  isOrganizer: boolean;
  orgBrand?: string;
  orgUsername?: string;
  orgLogoUrl?: string;
  isLineup?: boolean;
  lineupName?: string;
  lineupCategory?: string;
  lineupUsername?: string;
  lineupLogoUrl?: string; // real, uploaded logo — same role as orgLogoUrl
  isPromoter?: boolean;
  promoterBrand?: string;
  promoterUsername?: string;
  promoterPlan?: string;
  promoterLogoUrl?: string; // real, uploaded logo — same role as orgLogoUrl
  isVenue?: boolean;
  venueName?: string;
  venueId?: string; // links to the Venue record created at onboarding
  venueLogoUrl?: string; // real, uploaded logo — same role as orgLogoUrl
  // Elevated roles (organizer/promoter/lineup/venue) are always manually
  // reviewed by the team — the isOrganizer/isPromoter/isLineup/isVenue flags
  // above only flip true once approved. Guest ID verification (idVerified)
  // stays automatic and is unaffected by this. See BACKEND.md "Identity & KYC".
  pendingRole?: 'organizer' | 'promoter' | 'lineup' | 'venue';
  roleStatus?: 'pending' | 'approved' | 'rejected';
  roleRejectionReason?: string;
  attendanceVisibility?: 'off' | 'followers' | 'public'; // who can see events I'm attending (default off)
  discoverable?: boolean; // opt-in for the real "People" directory — off by default, or on if cookies were accepted (see CookieConsent.tsx)
  marketingConsent?: boolean; // mirrors the "Analytics & advertising" cookie choice — gates the server-side Meta Conversions API
  autoRenew?: boolean; // auto-renew subscriptions / featured placements
  // Set once the soft-required "finish your profile" step is completed —
  // see FinishProfile.tsx / POST /me/complete-profile-reward. Presence of
  // profileRewardClaimedAt is what hides the post-booking nudge going forward.
  profileRewardClaimedAt?: string;
  profileRewardCode?: string;
}

export interface PayMethod {
  id: string;
  type: 'upi' | 'card';
  label: string; // e.g. "riya@upi" or "Visa •••• 4242"
  holder?: string; // card-holder name
  expiry?: string; // MM/YY — CVV is never stored
  isDefault: boolean;
  usedCount?: number; // only set on auto-saved methods (see WalletService.saveUsedMethod) — a repeat checkout with the same method increments this instead of creating a duplicate row
}

export interface WaitlistEntry {
  phone: string;
  name: string;
  joinedAt: string;
  status: 'waiting' | 'offered';
}

export interface JobApplication {
  id: string;
  jobId: string;
  name: string;
  email: string;
  phone: string;
  note: string;
  cv?: string; // uploaded CV file URL
  appliedAt: string;
}

export interface CareerJob {
  id: string;
  title: string;
  team: string;
  loc: string;
  type: string;
  status: 'open' | 'closed';
  about: string;
  responsibilities: string[];
  requirements: string[];
}

export interface HelpTicket {
  id: string;
  topic: string;
  subject: string;
  message: string;
  status: 'open' | 'resolved';
  createdAt: string;
  replies?: HelpTicketReply[];
}

export interface HelpTicketReply {
  id: string;
  message: string;
  createdAt: string;
  fromStaffId?: string | null;
  fromUserId?: string | null;
  fromStaff?: { name: string } | null;
}

/** Real CMS content — GET /testimonials, /faqs, /blogs, /policies, /banners
 * (admin's Content section). prebooze-web previously never called any of
 * these; every guest-facing "content" page (Testimonials.tsx, static/Faqs,
 * static/Blog(Post), static/Legal, Home.tsx's testimonial slider) read a
 * hardcoded data/mock.ts array instead. */
export interface CmsTestimonial {
  id: string;
  author: string;
  location: string;
  rating: number;
  quote: string;
  featured: boolean;
  createdAt: string;
}

export interface CmsReel {
  id: string;
  title: string;
  hue: number;
  active: boolean;
  videoUrl: string | null;
  posterUrl: string | null;
  // Set only for a paid organizer/venue reel (2026-10-24) tied to a real
  // event — null for an ordinary admin-created reel. See api/index.ts's
  // catalog.reels() / content.service.ts's reels() for how it's resolved.
  bookUrl: string | null;
  createdAt: string;
}

export interface CmsBanner {
  id: string;
  title: string; // internal campaign name, not shown to guests
  statusLabel: string;
  heading: string | null;
  description: string | null;
  ctaLabel: string | null;
  ctaLink: string | null;
  imageUrl: string | null;
  active: boolean;
  sort: number;
}

export interface CmsFaq {
  id: string;
  question: string;
  answer: string;
  audience: 'guests' | 'organizers';
  sort: number;
}

export interface CmsBlogSummary {
  id: string;
  title: string;
  meta: string;
  category: string | null;
  bannerUrl: string | null;
  updatedAt: string;
}

export interface CmsBlog extends CmsBlogSummary {
  content: string | null;
  createdAt: string;
  seo?: { title?: string; description?: string; keywords?: string | string[] } | null;
}

export interface CmsPolicySummary {
  id: string;
  title: string;
  slug: string;
  updatedAt: string;
}

export interface CmsPolicy extends CmsPolicySummary {
  sections: { heading: string; body: string }[];
}
