/** The ONE real, live-backend-connected slice of prebooze-admin — everything
 * else in this app is mock/localStorage (see AdminContext.tsx), since there
 * was never a real staff session to call the live Admin API with. This does
 * its own real login (POST /admin/auth/login, real staff email+password,
 * handling the optional 2FA step) and stores the resulting JWT separately
 * from the mock `pba_session` — a deliberate, scoped exception, not a
 * pattern to copy elsewhere without the same real-auth treatment. */
import type { Seo } from '../types';

const API_URL = import.meta.env.VITE_API_URL as string | undefined;
const TOKEN_KEY = 'pba_live_staff_token';

export function getLiveToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setLiveToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearLiveToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export function liveApiEnabled(): boolean {
  return Boolean(API_URL);
}

class LiveApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function liveFetch<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  if (!API_URL) throw new LiveApiError(0, 'Live API not configured (VITE_API_URL missing)');
  const token = getLiveToken();
  const res = await fetch(API_URL + path, {
    method: options.method ?? (options.body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    if (res.status === 401) clearLiveToken();
    throw new LiveApiError(res.status, err.message ?? res.statusText);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const liveAuth = {
  login: (email: string, password: string) =>
    liveFetch<{ token?: string; requires2fa?: boolean; staffId?: string; staff?: { name: string; roleName: string } }>('/admin/auth/login', {
      body: { email, password },
    }),
  verify2fa: (staffId: string, code: string) => liveFetch<{ token: string; staff: { name: string; roleName: string } }>('/admin/auth/verify-2fa', { body: { staffId, code } }),
  forgotPassword: (email: string) => liveFetch<{ ok: true }>('/admin/auth/forgot-password', { body: { email } }),
  resetPassword: (token: string, newPassword: string) => liveFetch<{ ok: true }>('/admin/auth/reset-password', { body: { token, newPassword } }),
};

export interface LiveStaffMe {
  id: string;
  name: string;
  email: string;
  roleName: string;
  permissions: Record<string, Record<string, boolean>>;
  city?: string;
  lastActiveAt?: string;
  leadRoleScope: string[];
}
/** The signed-in staffer's own account — distinct from AdminStaffController
 * (Owner-only management of everyone else's Staff rows). */
export const liveMe = {
  get: () => liveFetch<LiveStaffMe>('/admin/auth/me'),
  update: (body: { name?: string; email?: string }) => liveFetch<LiveStaffMe>('/admin/auth/me', { method: 'PATCH', body }),
  changePassword: (currentPassword: string, newPassword: string) =>
    liveFetch<{ ok: true }>('/admin/auth/me/password', { body: { currentPassword, newPassword } }),
};

export interface LiveSubTier {
  id: string;
  role: 'organizer' | 'promoter' | 'venue' | 'lineup';
  name: string;
  price: number;
  guests: number | null;
  razorpayPlanId: string | null;
}

export const liveSubTiers = {
  list: (role?: string) => liveFetch<LiveSubTier[]>('/admin/sub-tiers' + (role ? `?role=${role}` : '')),
  create: (body: { role: string; name: string; price: number; guests?: number }) => liveFetch<LiveSubTier>('/admin/sub-tiers', { body }),
  update: (id: string, body: { name?: string; price?: number; guests?: number }) => liveFetch<LiveSubTier>(`/admin/sub-tiers/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/sub-tiers/${id}`, { method: 'DELETE' }),
};

export interface LiveSubscription {
  id: string;
  role: string;
  entityId: string;
  entityName: string;
  status: string;
  paidCount: number;
  currentStart: string | null;
  currentEnd: string | null;
  tier: { name: string; price: number };
}

export const liveSubscriptions = {
  list: (role?: string) => liveFetch<LiveSubscription[]>('/admin/subscriptions' + (role ? `?role=${role}` : '')),
};

export interface LiveFeatured {
  id: string;
  type: 'event' | 'organizer' | 'promoter' | 'lineup' | 'venue';
  refId: string;
  entityName: string;
  city: string;
  status: 'pending' | 'active' | 'rejected' | 'expired';
  billing: 'per_event' | 'monthly';
  amount: number;
  // Present on every row (the API returns the full Featured record), just
  // not previously declared here — GST-inclusive total actually charged.
  // The whole `amount` is real Prebooze income for Featured (no ad-spend
  // pass-through the way Marketing has), so there's no separate margin
  // field the way LiveMarketingOrder has one.
  gstPct: number | null;
  gstAmount: number | null;
  total: number | null;
  createdAt: string;
  expiresAt: string;
  paid: boolean;
  expiryReminderSentAt: string | null;
  featuredSubscriptionId: string | null;
}
export interface LiveFeaturedRates {
  perEvent: number;
  organizerMonthly: number;
  promoterMonthly: number;
  lineupMonthly: number;
  venueMonthly: number;
}
export interface LiveFeaturedSubscription {
  id: string;
  type: 'organizer' | 'promoter' | 'lineup' | 'venue';
  refId: string;
  entityName: string;
  city: string;
  amount: number;
  status: 'created' | 'authenticated' | 'active' | 'pending' | 'halted' | 'cancelled' | 'completed' | 'expired';
  paidCount: number;
  currentStart: string | null;
  currentEnd: string | null;
}
export const liveFeatured = {
  list: (status?: string) => liveFetch<LiveFeatured[]>('/admin/featured' + (status ? `?status=${status}` : '')),
  approve: (id: string) => liveFetch<LiveFeatured>(`/admin/featured/${id}/approve`, { method: 'POST' }),
  reject: (id: string) => liveFetch<LiveFeatured>(`/admin/featured/${id}/reject`, { method: 'POST' }),
  remind: (id: string) => liveFetch<{ ok: true; sentTo: string }>(`/admin/featured/${id}/remind`, { method: 'POST' }),
  rates: () => liveFetch<LiveFeaturedRates>('/featured/rates'),
  updateRates: (body: Partial<LiveFeaturedRates>) => liveFetch<LiveFeaturedRates>('/admin/featured/rates', { method: 'PATCH', body }),
  // Disabled server-side with the Razorpay removal (2026-09-21) — the route
  // (AdminFeaturedController.subscriptions) is commented out, so this 404s.
  // Featured.tsx used to Promise.all() this alongside list()/rates(), which
  // meant the one dead call failed the WHOLE page load — the identical bug
  // MarketingService's own admin page had (see liveMarketing.subscriptions'
  // comment). Left here, unused, for whenever recurring billing is rebuilt
  // on PhonePe.
  subscriptions: () => liveFetch<LiveFeaturedSubscription[]>('/admin/featured/subscriptions'),
};

export interface LiveMarketingOrder {
  id: string;
  ownerType: 'organizer' | 'venue';
  organizerId: string | null;
  venueId: string | null;
  entityName: string | null;
  eventId: string | null;
  eventTitle: string | null;
  amount: number;
  // marginPct of `amount` is the only part that's real Prebooze income —
  // the rest is pass-through ad spend meant to actually fund the Meta
  // campaign, never Prebooze's own revenue (unlike Featured, where the
  // whole amount is income — see LiveFeatured's own comment).
  marginPct: number;
  gstPct: number | null;
  gstAmount: number | null;
  total: number | null;
  status: 'pending' | 'active' | 'rejected' | 'expired';
  // Forward-only progress while status is 'pending' — see MarketingOrder's
  // own schema comment. Admin's raw rows always have the real string;
  // listOrdersForAdmin returns the table row as-is (unlike toPublicOrder's
  // organizer/venue view, which nulls this out once no longer pending).
  pipelineStatus: 'requested' | 'received' | 'initiated' | 'processed';
  metaCampaignId: string | null;
  paymentId: string | null;
  createdAt: string;
  periodEnd: string | null;
  // Admin-set at activation (2026-10-04), independent of periodEnd (which
  // only ever applies to a 30-day-plan row) — when this specific campaign
  // is meant to stop. Null means it runs until manually stopped.
  endDate: string | null;
  // 'ads' (Meta Ads, the default) | 'banner' | 'reel' (2026-10-24) — see
  // MarketingOrder.productType's own schema comment. banner/reel orders
  // carry creativeUrl/creativePosterUrl/days instead of ever getting a
  // metaCampaignId; admin reviews the creative and calls activatePlacement
  // (not setCampaign) to build the real Banner/Reel row and go live.
  productType: 'ads' | 'banner' | 'reel';
  creativeUrl: string | null;
  creativePosterUrl: string | null;
  days: 3 | 7 | 15 | 30 | null;
}
export interface LivePlacementRates { day3: number; day7: number; day15: number; day30: number; }
export interface LiveMarketingSubscription {
  id: string;
  ownerType: 'organizer' | 'venue';
  organizerId: string | null;
  venueId: string | null;
  entityName: string | null;
  amountPerCycle: number;
  marginPct: number;
  status: string;
  currentStart: string | null;
  currentEnd: string | null;
  paidCount: number;
  updatedAt: string;
}
export interface LiveMarketingRates { perEvent: number; day7: number; day15: number; monthly: number; marginPct: number; }
export interface LiveMarketingRealPerformance {
  spend: number; impressions: number; reach: number; clicks: number; ctr: number;
  assumedMargin: number; assumedAdSpend: number;
}
// Real lifetime spend fetched fresh from Meta across every live/ran
// campaign (2026-10-04) — on-demand only, one Graph API call per campaign,
// never auto-fetched on page load. See MarketingService.adminAdSpendSummary.
export interface LiveAdSpendSummary {
  heldAwaitingActivation: number;
  inLiveCampaignsBudget: number;
  currentlySpending: number;
  remainingInLiveCampaigns: number;
}

/** Admin visibility + the Meta-campaign handoff for the organizer/venue-paid
 * ads product (MarketingService) — same read-only-plus-review-queue
 * boundary as liveFeatured: the owner's own request/subscribe/cancel stay
 * on their own console, admin can only see the queue, reject, and record
 * the real Meta campaign id once it's been set up by hand. */
export const liveMarketing = {
  orders: (status?: string) => liveFetch<LiveMarketingOrder[]>('/admin/marketing/orders' + (status ? `?status=${status}` : '')),
  // Subscriptions were disabled with the Razorpay removal (2026-09-21) — the
  // backend route (AdminMarketingController.listSubscriptions) is commented
  // out, so calling it 404s. Marketing.tsx used to Promise.all() this
  // alongside orders()/rates(), which meant the whole page failed to load —
  // hiding real, paid orders — the instant this dead call ran. Left here,
  // unused, only so a future recurring-billing rebuild has the exact real
  // shape to restore.
  subscriptions: () => liveFetch<LiveMarketingSubscription[]>('/admin/marketing/subscriptions'),
  setCampaign: (id: string, metaCampaignId: string, endDate?: string) => liveFetch<LiveMarketingOrder>(`/admin/marketing/${id}/campaign`, { method: 'PATCH', body: { metaCampaignId, endDate } }),
  stop: (id: string) => liveFetch<LiveMarketingOrder>(`/admin/marketing/${id}/stop`, { method: 'POST' }),
  advancePipeline: (id: string, pipelineStatus: string) => liveFetch<LiveMarketingOrder>(`/admin/marketing/${id}/pipeline`, { method: 'PATCH', body: { pipelineStatus } }),
  // Real spend/impressions/reach/clicks from Meta, fetched fresh on every
  // call (never cached) — see MetaInsightsService's own doc comment.
  realPerformance: (id: string) => liveFetch<LiveMarketingRealPerformance>(`/admin/marketing/${id}/real-performance`),
  adSpendSummary: () => liveFetch<LiveAdSpendSummary>('/admin/marketing/ad-spend-summary'),
  reject: (id: string, reason?: string) => liveFetch<LiveMarketingOrder>(`/admin/marketing/${id}/reject`, { method: 'POST', body: { reason } }),
  rates: () => liveFetch<LiveMarketingRates>('/admin/marketing/rates'),
  updateRates: (body: Partial<LiveMarketingRates>) => liveFetch<LiveMarketingRates>('/admin/marketing/rates', { method: 'PATCH', body }),
  // ---------- hero banner / reel marketing ----------
  placementRates: (productType: 'banner' | 'reel') => liveFetch<LivePlacementRates>(`/admin/marketing/placement-rates/${productType}`),
  updatePlacementRates: (productType: 'banner' | 'reel', body: Partial<LivePlacementRates>) =>
    liveFetch<LivePlacementRates>(`/admin/marketing/placement-rates/${productType}`, { method: 'PATCH', body }),
  // Builds the real Banner/Reel row from the order's creative + whatever
  // admin fills in here, and flips the order active in one step — see
  // MarketingService.adminActivatePlacement.
  activatePlacement: (id: string, body: { heading?: string; description?: string; ctaLabel?: string; imageUrl?: string; videoUrl?: string; posterUrl?: string }) =>
    liveFetch<LiveMarketingOrder>(`/admin/marketing/${id}/activate-placement`, { method: 'PATCH', body }),
};

export interface LiveTicketTier {
  id: string;
  name: string;
  price: number;
  quantity: number;
  description: string | null;
  includes: string[];
  sold: number;
  coverCharge: number;
  coverChargeNote: string | null;
  freeCutoff: string | null;
  lateFeePrice: number | null;
}
export interface LiveSeo { title: string; description: string; keywords: string; }
export interface LiveLineupItem { name: string; role: string; }
export interface LivePartyRule { title: string; body: string; }
export interface LivePromoterConfig { enabled: boolean; cap: number; cutoff: string; allowedPromoters: string[]; guestListPromoters?: string[]; perHeadPayout: boolean; perHeadAmount: number; allowTeams: boolean; revenueShare?: Record<string, number>; }
export interface LiveEvent {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: string;
  subCategory: string | null;
  ageLimit: string;
  tags: string[];
  date: string;
  durationHrs: number;
  // Optional — for a multi-day series (a workshop running daily over N
  // days), `date` stays the first session's start but the event only
  // counts as "over" once seriesEndDate passes. Null for a normal
  // single-day/single-session event.
  seriesEndDate: string | null;
  status: 'draft' | 'pending' | 'approved' | 'rejected';
  rejectionReason: string | null;
  // Which wizard step(s) — see EVENT_SECTIONS — an admin flagged as the
  // actual problem, alongside the free-text rejectionReason above. Same
  // pattern as LiveKycApplication.rejectedDocTypes.
  rejectedSections: string[];
  conditions: string[];
  rules: LivePartyRule[];
  lineup: LiveLineupItem[];
  posterHue: number;
  posterUrl: string | null;
  galleryUrls: string[];
  teaserVideoUrl: string | null;
  socialBanners: { postUrl?: string; storyUrl?: string } | null;
  seo: LiveSeo | null;
  promoterConfig: LivePromoterConfig | null;
  commission: number | null;
  paidOut: boolean;
  salesPaused: boolean;
  // Optional — a private-address event has no venueId at all; privateCity/
  // privateLocality are set instead, and that's all guests ever see.
  venueId: string | null;
  privateCity: string | null;
  privateLocality: string | null;
  // null for a venue-hosted event with no collaborating organizer — see
  // hostedByVenue below. Always set for every event created the normal
  // organizer way.
  organizerId: string | null;
  // true when the venue itself is the event's host/owner (not just a
  // booked location an organizer picked) — absent/false for every event
  // created the normal organizer way.
  hostedByVenue?: boolean;
  venue: { id: string; name: string; city: string } | null;
  organizer: { id: string; brandName: string } | null;
  tiers: LiveTicketTier[];
  // Real, registered co-organizers — full access to this one event (bookings,
  // attendees, revenue, commission), shown on both public profiles, no
  // revenue split. Always real Organizer ids, never free text. Only ever
  // set by OrganizerService.saveEvent, shared by both the organizer's own
  // upsertEvent and this admin editor.
  collaboratorOrganizerIds?: string[];
}
export interface LiveEventInput {
  id?: string;
  // Optional only when editing an event that's already legitimately
  // venue-hosted (Event.hostedByVenue, no organizer by design) — required
  // for a new event or any organizer-run one.
  organizerId?: string;
  title: string;
  description?: string;
  category?: string;
  subCategory?: string;
  ageLimit?: string;
  date?: string;
  durationHrs?: number;
  seriesEndDate?: string | null;
  venueId?: string;
  privateCity?: string;
  privateLocality?: string;
  status?: 'draft' | 'pending';
  conditions?: string[];
  rules?: LivePartyRule[];
  lineup?: LiveLineupItem[];
  posterHue?: number;
  posterUrl?: string | null;
  seo?: LiveSeo;
  promoterConfig?: LivePromoterConfig;
  galleryUrls?: string[];
  teaserVideoUrl?: string | null;
  socialBanners?: { postUrl?: string; storyUrl?: string };
  tiers?: { id?: string; name: string; price: number; quantity: number; description?: string; includes?: string[]; coverCharge?: number; coverChargeNote?: string; freeCutoff?: string; lateFeePrice?: number }[];
  collaboratorOrganizerIds?: string[];
}
export const liveEvents = {
  list: (status?: string) => liveFetch<LiveEvent[]>('/admin/events' + (status ? `?status=${status}` : '')),
  create: (body: LiveEventInput) => liveFetch<LiveEvent>('/admin/events', { body }),
  update: (id: string, body: Omit<LiveEventInput, 'id'>) => liveFetch<LiveEvent>(`/admin/events/${id}`, { method: 'PATCH', body }),
  approve: (id: string) => liveFetch<LiveEvent>(`/admin/events/${id}/approve`, { method: 'POST' }),
  reject: (id: string, reason: string, rejectedSections?: string[]) => liveFetch<LiveEvent>(`/admin/events/${id}/reject`, { method: 'POST', body: { reason, rejectedSections } }),
  setCommission: (id: string, commission: number | null) => liveFetch<LiveEvent>(`/admin/events/${id}/commission`, { method: 'PATCH', body: { commission } }),
  setPaidOut: (id: string, paidOut: boolean) => liveFetch<LiveEvent>(`/admin/events/${id}/paid-out`, { method: 'PATCH', body: { paidOut } }),
  setSalesPaused: (id: string, paused: boolean) => liveFetch<LiveEvent>(`/admin/events/${id}/pause-sales`, { method: 'PATCH', body: { paused } }),
  setPoster: (id: string, posterUrl: string | null) => liveFetch<LiveEvent>(`/admin/events/${id}/poster`, { method: 'PATCH', body: { posterUrl } }),
  previewLink: (id: string) => liveFetch<{ url: string }>(`/admin/events/${id}/preview-link`),
  // Real delete — blocked server-side the instant a single real Booking
  // exists (see OrganizerService.adminDeleteEvent). Any organizer's event,
  // no ownership check ("admin god mode").
  delete: (id: string) => liveFetch<{ ok: true }>(`/admin/events/${id}`, { method: 'DELETE' }),
};

export const liveMedia = {
  // posterUrl is only present for video uploads — StorageService generates
  // it server-side (first-frame JPEG) so the guest homepage can show a
  // lightweight poster instead of autoplaying every reel's raw video.
  upload: async (file: File): Promise<{ url: string; posterUrl?: string }> => {
    const token = getLiveToken();
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${API_URL}/admin/media/upload`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!res.ok) throw new LiveApiError(res.status, 'Upload failed');
    return res.json();
  },
};

export interface LiveKycApplication {
  id: string;
  kind: 'organizer' | 'promoter' | 'lineup' | 'venue';
  status: 'pending' | 'approved' | 'rejected';
  payload: Record<string, unknown>;
  documents: { type: string; path: string }[];
  // Which specific documents.type caused a rejection — set by the reviewer
  // on reject() below. Lets the applicant's own resubmission form show
  // exactly what's wrong instead of wiping everything (see
  // OrganizerVerification.tsx's rejectedSub handling).
  rejectedDocTypes: string[];
  createdAt: string;
  reviewedBy: string | null;
  reviewNote: string | null;
  user: { phone: string; name: string; email: string | null };
}
export const liveKyc = {
  list: (status?: string) => liveFetch<LiveKycApplication[]>('/admin/kyc' + (status ? `?status=${status}` : '')),
  approve: (id: string) => liveFetch<{ ok: true }>(`/admin/kyc/${id}/approve`, { method: 'POST' }),
  reject: (id: string, reason: string, docTypes?: string[]) => liveFetch<{ ok: true }>(`/admin/kyc/${id}/reject`, { method: 'POST', body: { reason, docTypes } }),
  // Lead team — "Start Onboarding". Only what a sales call would realistically
  // produce; no GSTIN/PAN/bank/documents here at all, see the two below.
  startOrganizerOnboarding: (
    leadId: string,
    body: {
      brandName: string; contactPerson: string;
      city: string; state: string; country: string; pincode?: string;
      eventTypes: string; about?: string;
      socialLinks?: { instagram?: string; facebook?: string; other?: string[] };
      confirmExistingUser?: boolean;
    },
  ) => liveFetch<LiveKycApplication>(`/admin/kyc/organizer/from-lead/${leadId}`, { body }),
  // Verification team only — GSTIN/PAN/bank details.
  addVerificationDetails: (
    id: string,
    body: { gstin?: string; pan?: string; bankName?: string; bankAccount?: string; accountHolderName?: string; bankIfsc?: string },
  ) => liveFetch<LiveKycApplication>(`/admin/kyc/${id}/verification-details`, { method: 'PATCH', body }),
  // Verification team only — real KYC documents, already uploaded via
  // liveMedia.upload (this just records the resulting URLs).
  addDocuments: (id: string, documents: { type: string; path: string }[]) =>
    liveFetch<LiveKycApplication>(`/admin/kyc/${id}/documents`, { body: { documents } }),
};

/** KYC documents are served outside the /v1 prefix (see main.ts); older rows
 * (saved before StorageService started returning an absolute URL) still have
 * a bare "/uploads/…" path, so resolve those against the API origin here. */
export function resolveDocUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return (API_URL ?? '').replace(/\/v1\/?$/, '') + path;
}

export interface LiveBooking {
  id: string;
  userId: string;
  mainGuest: string;
  whatsapp: string;
  tierName: string;
  qty: number;
  total: number;
  status: 'confirmed' | 'cancelled' | 'refunded' | 'refund_requested';
  // 'offline' bookings are walk-up/phone/gate sales the organizer recorded
  // directly (see BookingsService.createOfflineBooking*) — self_collected
  // means the organizer already holds the guest's cash/UPI themselves and
  // only owes Prebooze its commission; payment_link means the guest paid
  // through a real Prebooze-hosted PhonePe link, same as any online sale.
  bookingSource: 'online' | 'offline';
  offlinePaymentMode: 'self_collected' | 'payment_link' | null;
  paymentMethod: string | null;
  paymentId: string | null;
  walletCreditUsed: number;
  refundedTo: 'wallet' | 'source' | null;
  // Set when the real Razorpay refund call failed after the booking was
  // already marked refunded (seat already freed, ledger already reversed
  // — only the actual payout to the guest didn't happen). Null for a
  // normal successful refund.
  refundFailedAt: string | null;
  // Real gateway-reported refund status — 'INITIATED' | 'COMPLETED' |
  // 'FAILED' | null (no gateway refund currently tracked). Set by a real
  // pg.refund.* webhook, or by "record external refund" for one initiated
  // directly on the gateway dashboard (see BookingsService.
  // reconcilePhonePeRefund / adminRecordExternalRefund).
  refundGatewayState: 'INITIATED' | 'COMPLETED' | 'FAILED' | null;
  refundGatewayRefundId: string | null;
  // The real amount the gateway actually refunded (rupees) — from PhonePe's
  // own callback/status response, or staff-entered when recorded manually.
  // Prefer this over pendingRefundAmount (our own estimate) whenever set.
  refundGatewayAmount: number | null;
  // Only present once a refund's actually been attempted — what
  // retryRefund() will send, net of gateway-fee/WhatsApp deductions (the
  // gateway-fee part is Razorpay-only; PhonePe UPI costs nothing to
  // process, see BookingsService.gatewayFeeLostOn). Not the same as `total`.
  pendingRefundAmount?: number;
  // Set when the organizer has already signed off on this refund request
  // from their own console/app — a real second opinion, not a bypass:
  // this never triggers the actual refund, only tells admin the organizer
  // already agrees, to help staff move faster on the queue.
  orgApprovedRefundAt: string | null;
  createdAt: string;
  checkedIn: boolean;
  checkedInAt: string | null;
  adminNote: string | null;
  guests: { name: string; checkedIn: boolean; gender?: string; whatsapp?: string }[];
  user: { name: string; phone: string; email: string };
  event: { id: string; title: string; date: string };
  qrToken: string;
  promoter: { id: string; name: string; slug: string } | null;
  promoterCommission: number;
  promoterVia: string | null;
}
export const liveBookings = {
  list: (status?: string, userId?: string) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (userId) params.set('userId', userId);
    const qs = params.toString();
    return liveFetch<LiveBooking[]>('/admin/bookings' + (qs ? `?${qs}` : ''));
  },
  get: (id: string) => liveFetch<LiveBooking>(`/admin/bookings/${encodeURIComponent(id)}`),
  approveRefund: (id: string) => liveFetch<LiveBooking>(`/admin/bookings/${encodeURIComponent(id)}/refund/approve`, { method: 'POST' }),
  declineRefund: (id: string) => liveFetch<LiveBooking>(`/admin/bookings/${encodeURIComponent(id)}/refund/decline`, { method: 'POST' }),
  retryRefund: (id: string) => liveFetch<{ ok: true }>(`/admin/bookings/${encodeURIComponent(id)}/refund/retry`, { method: 'POST' }),
  recordExternalRefund: (id: string, refundId: string, amount?: number) =>
    liveFetch<LiveBooking>(`/admin/bookings/${encodeURIComponent(id)}/refund/external`, { method: 'POST', body: { refundId, amount } }),
  checkRefundStatus: (id: string) =>
    liveFetch<LiveBooking>(`/admin/bookings/${encodeURIComponent(id)}/refund/check-status`, { method: 'POST' }),
  resendEmail: (id: string) => liveFetch<{ ok: true }>(`/admin/bookings/${encodeURIComponent(id)}/resend-email`, { method: 'POST' }),
  setNote: (id: string, note: string) => liveFetch<{ ok: true }>(`/admin/bookings/${encodeURIComponent(id)}/note`, { method: 'POST', body: { note } }),
  // Replaces everything after the main attendee (index 0, untouched) —
  // e.g. filling in the second person's name on a Couple ticket that was
  // booked before per-attendee names were required.
  setGuests: (id: string, guests: { name: string; gender?: string; whatsapp?: string }[]) =>
    liveFetch<{ ok: true; guests: LiveBooking['guests'] }>(`/admin/bookings/${encodeURIComponent(id)}/guests`, { method: 'POST', body: { guests } }),
  // For offline/payment-link bookings where the guest's own User row was
  // created from just a phone number — lets staff add/correct the email on
  // file so ticket-resend and future confirmations can actually reach them.
  setGuestEmail: (id: string, email: string) =>
    liveFetch<{ ok: true }>(`/admin/bookings/${encodeURIComponent(id)}/guest-email`, { method: 'POST', body: { email } }),
};

export interface LiveCustomer {
  id: string;
  name: string;
  phone: string;
  email?: string;
  city: string;
  gender: string;
  verified: boolean;
  bookings: number;
  spend: number;
  status: 'active' | 'unverified' | 'blocked';
  segment: 'guests' | 'organizers';
  // Which surface this guest most recently logged in from — see User.
  // lastLoginPlatform's own schema comment.
  lastLoginPlatform?: string;
  // Distinct event titles / organizer brand names this guest has a real,
  // non-cancelled booking against — powers the Customers page's event/org
  // name filters. Empty for a guest with no bookings yet.
  events: string[];
  organizers: string[];
  // Same data as events/organizers above, but paired — a guest can have
  // booked events from more than one organizer, so this is what actually
  // lets the event dropdown narrow once an organizer is picked.
  eventOrgPairs: { event: string; organizer: string | null }[];
}
/** Full profile — admin-only detail view (GET /admin/customers/:id).
 * Organizers never get this shape; they only ever see the basic
 * name/gender/whatsapp Booking.guests already carries. */
export interface LiveCustomerDetail extends LiveCustomer {
  state?: string;
  country?: string;
  pincode?: string;
  dob?: string;
  // Never directly editable — self-declared at checkout for an 18+/21+
  // event, or auto-computed the moment a real dob is saved (which always
  // wins once it exists). Absent until either of those happens.
  age?: number;
  profession?: string;
  languages?: string;
  bio?: string;
  socialLinks: Record<string, string>;
  interests: string[];
  avatarUrl?: string;
  phoneVerified: boolean;
  idVerified: boolean;
  profilePct: number;
  joined: string;
  blocked: boolean;
  // lastLoginPlatform already comes from LiveCustomer above; lastLoginAt
  // (exact timestamp) is only ever returned on this full-detail shape.
  lastLoginAt?: string;
}
export const liveCustomers = {
  list: (segment?: 'guests' | 'organizers') => liveFetch<LiveCustomer[]>('/admin/customers' + (segment ? `?segment=${segment}` : '')),
  get: (id: string) => liveFetch<LiveCustomerDetail>(`/admin/customers/${id}`),
  create: (body: { name: string; phone: string; email?: string; city?: string; gender?: string; verified?: boolean }) =>
    liveFetch<LiveCustomer>('/admin/customers', { body }),
  setBlocked: (id: string, blocked: boolean) => liveFetch<{ ok: true }>(`/admin/customers/${id}/block`, { method: 'PATCH', body: { blocked } }),
  updatePhone: (id: string, phone: string) => liveFetch<LiveCustomerDetail>(`/admin/customers/${id}/phone`, { method: 'PATCH', body: { phone } }),
  update: (id: string, body: { name?: string; email?: string; city?: string; state?: string; country?: string; pincode?: string; dob?: string; gender?: string; profession?: string; languages?: string; bio?: string; lastLoginPlatform?: 'app' | 'web' }) =>
    liveFetch<LiveCustomerDetail>(`/admin/customers/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/customers/${id}`, { method: 'DELETE' }),
};

export interface LiveOrganizer {
  id: string; brandName: string; username: string; verified: boolean; city: string;
  userId: string | null;
  state: string | null; country: string | null; pincode: string | null; since: string;
  rating: number; reviewCount: number; eventsHosted: number; followers: number; following: number;
  about: string; logoHue: number; logoUrl: string | null; contact: string; contactPerson: string | null; phone: string | null;
  eventTypes: string | null; socialLinks: { instagram?: string; facebook?: string; other?: string[] } | null; seo: Seo | null;
  // Distinct cities of this organizer's approved events — separate from
  // `city` (their registered address). A touring organizer (full-India tour,
  // say) is registered in one home city but needs to surface when staff
  // filter by any city they're actually playing.
  eventCities: string[];
}
// GSTIN/PAN/bank live here now, not on LiveOrganizer — see PaymentProfile
// (prebooze-api). Self-serve, plural, no admin review — this admin surface
// is support-ticket convenience, same "god mode" edit access admin already
// has over everything else.
export interface LivePaymentProfile {
  id: string; organizerId: string; isDefault: boolean;
  legalName: string; businessAddress: string;
  country: string | null; state: string | null; city: string | null; pincode: string | null;
  bankAccountNumber: string; bankLast4: string; accountHolderName: string; ifsc: string; branch: string | null;
  pan: string; gstin: string | null; noGst: boolean;
  createdAt: string; updatedAt: string;
}
export interface LivePromoter {
  id: string; slug: string; name: string; verified: boolean; city: string;
  state: string | null; country: string | null; pincode: string | null;
  bio: string; links: string[];
  followers: number; eventsPromoted: number; guestsBrought: number; showRate: number; planId: string;
  contact: string | null; seo: Seo | null; logoUrl: string | null;
  // Flat on Promoter (not a plural PaymentProfile like organizer/venue) —
  // GET /admin/promoters already returns these, just wasn't typed here yet.
  bankName: string | null; bankAccountNumber: string | null; bankLast4: string | null;
  accountHolderName: string | null; ifsc: string | null;
}
export interface LiveLineup {
  id: string; slug: string; name: string; category: string; verified: boolean; city: string;
  state: string | null; country: string | null; pincode: string | null; bio: string; logoUrl: string | null;
  links: string[]; followers: number; eventsPlayed: number; hue: number; emoji: string; seo: Seo | null;
}
export type VenueDayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type VenueDayTiming = { open: string; close: string; closed: boolean };
export type VenueTimingsByDay = Partial<Record<VenueDayKey, VenueDayTiming>>;
export interface LiveVenue {
  id: string; name: string; verified: boolean; type: string; locality: string; city: string;
  userId: string | null;
  state: string | null; country: string | null; pincode: string | null; pendingCity: string | null;
  address: string;
  capacity: number; rating: number; followers: number; amenities: string[]; about: string; timings: string | null;
  timingsByDay: VenueTimingsByDay | null;
  photoHue: number; license: string | null; contact: string | null; rules: string | null; seo: Seo | null;
  contactPerson: string | null; contactPersonPhone: string | null;
  socialLinks: { instagram?: string; facebook?: string; other?: string[] } | null;
  logoUrl: string | null; galleryUrls: string[];
  hostingEnabled: boolean;
}

export interface LiveOrgStaffMember {
  id: string; name: string; phone: string | null; roleName: string; scan: boolean; userId: string | null; createdAt: string;
}
export const liveOrganizers = {
  list: () => liveFetch<LiveOrganizer[]>('/admin/organizers'),
  create: (body: { brandName: string; city?: string; state?: string; country?: string; pincode?: string; contact?: string }) => liveFetch<LiveOrganizer>('/admin/organizers', { body }),
  update: (id: string, body: Partial<LiveOrganizer>) => liveFetch<LiveOrganizer>(`/admin/organizers/${id}`, { method: 'PATCH', body }),
  setVerified: (id: string, verified: boolean) => liveFetch<LiveOrganizer>(`/admin/organizers/${id}/verify`, { method: 'POST', body: { verified } }),
  team: (id: string) => liveFetch<LiveOrgStaffMember[]>(`/admin/organizers/${id}/team`),
  removeTeamMember: (id: string, staffId: string) => liveFetch<{ ok: true }>(`/admin/organizers/${id}/team/${staffId}`, { method: 'DELETE' }),
  paymentProfiles: (id: string) => liveFetch<LivePaymentProfile[]>(`/admin/organizers/${id}/payment-profiles`),
  updatePaymentProfile: (id: string, profileId: string, body: Partial<LivePaymentProfile>) =>
    liveFetch<LivePaymentProfile>(`/admin/organizers/${id}/payment-profiles/${profileId}`, { method: 'PATCH', body }),
};
export const livePromoters = {
  list: () => liveFetch<LivePromoter[]>('/admin/promoters'),
  create: (body: { name: string; city?: string; contact?: string }) => liveFetch<LivePromoter>('/admin/promoters', { body }),
  update: (id: string, body: Partial<LivePromoter>) => liveFetch<LivePromoter>(`/admin/promoters/${id}`, { method: 'PATCH', body }),
  setVerified: (id: string, verified: boolean) => liveFetch<LivePromoter>(`/admin/promoters/${id}/verify`, { method: 'POST', body: { verified } }),
};
// Same shape as LivePaymentProfile (organizer's) — VenuePaymentProfile is an
// exact mirror of PaymentProfile in the schema, just keyed by venueId.
export interface LiveVenuePaymentProfile {
  id: string; venueId: string; isDefault: boolean;
  legalName: string; businessAddress: string;
  country: string | null; state: string | null; city: string | null; pincode: string | null;
  bankAccountNumber: string; bankLast4: string; accountHolderName: string; ifsc: string; branch: string | null;
  pan: string; gstin: string | null; noGst: boolean;
  createdAt: string; updatedAt: string;
}
export const liveVenues = {
  list: () => liveFetch<LiveVenue[]>('/admin/venues'),
  create: (body: { name: string; city: string; state?: string; country?: string; pincode?: string; address?: string; capacity?: number; type?: string }) => liveFetch<LiveVenue>('/admin/venues', { body }),
  update: (id: string, body: Partial<LiveVenue>) => liveFetch<LiveVenue>(`/admin/venues/${id}`, { method: 'PATCH', body }),
  setVerified: (id: string, verified: boolean) => liveFetch<LiveVenue>(`/admin/venues/${id}/verify`, { method: 'POST', body: { verified } }),
  approveCityChange: (id: string) => liveFetch<LiveVenue>(`/admin/venues/${id}/city-change/approve`, { method: 'POST' }),
  rejectCityChange: (id: string) => liveFetch<LiveVenue>(`/admin/venues/${id}/city-change/reject`, { method: 'POST' }),
  paymentProfiles: (id: string) => liveFetch<LiveVenuePaymentProfile[]>(`/admin/venues/${id}/payment-profiles`),
  updatePaymentProfile: (id: string, profileId: string, body: Partial<LiveVenuePaymentProfile>) =>
    liveFetch<LiveVenuePaymentProfile>(`/admin/venues/${id}/payment-profiles/${profileId}`, { method: 'PATCH', body }),
};

export interface LiveVenueHostingRequest {
  id: string; venueId: string; status: 'pending' | 'approved' | 'rejected';
  contactedAt: string | null; reviewedBy: string | null; reviewNote: string | null;
  reviewedAt: string | null; createdAt: string;
  venue: { id: string; name: string; city: string; verified: boolean; contactPerson: string | null; contactPersonPhone: string | null; contact: string | null };
}
export const liveVenueHosting = {
  list: (status?: string) => liveFetch<LiveVenueHostingRequest[]>(`/admin/venues/hosting-requests${status ? `?status=${status}` : ''}`),
  markContacted: (id: string) => liveFetch<LiveVenueHostingRequest>(`/admin/venues/hosting-requests/${id}/contacted`, { method: 'POST' }),
  approve: (id: string) => liveFetch<LiveVenueHostingRequest>(`/admin/venues/hosting-requests/${id}/approve`, { method: 'POST' }),
  reject: (id: string, reviewNote?: string) => liveFetch<LiveVenueHostingRequest>(`/admin/venues/hosting-requests/${id}/reject`, { method: 'POST', body: { reviewNote } }),
};
export const liveLineups = {
  list: () => liveFetch<LiveLineup[]>('/admin/lineups'),
  create: (body: { name: string; category?: string; city?: string; state?: string; country?: string; pincode?: string }) => liveFetch<LiveLineup>('/admin/lineups', { body }),
  update: (id: string, body: Partial<LiveLineup>) => liveFetch<LiveLineup>(`/admin/lineups/${id}`, { method: 'PATCH', body }),
  setVerified: (id: string, verified: boolean) => liveFetch<LiveLineup>(`/admin/lineups/${id}/verify`, { method: 'POST', body: { verified } }),
};

export interface LiveDashboard {
  grossSales: number;
  ticketsSold: number;
  commissionEarned: number;
  refundsAmount: number;
  refundedTickets: number;
  pendingEvents: number;
  pendingRefunds: number;
  pendingKyc: number;
  totalCustomers: number;
  totalOrganizers: number;
  verifiedOrganizers: number;
  totalEvents: number;
  liveNow: number;
  totalBookings: number;
  topSellingEvents: { id: string; title: string; city: string; sold: number }[];
  ticketStats: { sold: number; available: number; checkedIn: number; refunded: number; cap: number };
  topPromoters: { id: string; name: string; showRate: number; earned: number }[];
  salesTrend: { date: string; gross: number }[];
  liveAndUpcoming: { id: string; title: string; date: string; status: string; revenue: number; sold: number }[];
}
export const liveDashboard = {
  overview: (days?: number, city?: string) => {
    const q = new URLSearchParams();
    if (days) q.set('days', String(days));
    if (city) q.set('city', city);
    const qs = q.toString();
    return liveFetch<LiveDashboard>('/admin/dashboard' + (qs ? `?${qs}` : ''));
  },
};

export interface LivePlatformDownloads {
  total: number;
  activeInstalls: number | null;
  history: { date: string; installs: number }[];
  status: 'ok' | 'pending';
}
export interface LiveAppDownloads {
  android: { partners: LivePlatformDownloads; guest: LivePlatformDownloads };
  ios: { partners: LivePlatformDownloads; guest: LivePlatformDownloads };
}
export interface LiveCityInstalls { city: string; count: number; }
export const liveAppDownloads = {
  overview: () => liveFetch<LiveAppDownloads>('/admin/app-downloads'),
  cities: () => liveFetch<LiveCityInstalls[]>('/admin/app-downloads/cities'),
};

export interface LiveFinance {
  commissionIncome: number;
  feeIncome: number;
  otherIncome: number;
  // Real GST collected on guests' behalf — real GSTIN activated
  // 2026-09-21. Excluded from otherIncome/totalIncome/netProfit (it's owed
  // to the government, not real revenue) but counted into `cash` below,
  // since it's real money currently held.
  gstCollected: number;
  // Real pass-through ad spend organizers/venues have paid for (Marketing
  // campaign) — real money held in the account, not Prebooze's own
  // revenue, same "excluded from income, counted into cash" treatment as
  // gstCollected, just a different kind of liability (2026-10-04).
  adSpendHeld: number;
  expensesByCat: Record<string, number>;
  totalExpenses: number;
  gross: number;
  payoutsDue: number;
  paidOut: number;
  totalIncome: number;
  netProfit: number;
  cash: number;
  refundsPending: number;
  sellingEvents: { id: string; title: string; city: string | null; revenue: number; commission: number; commissionAmt: number; paidOut: boolean }[];
  revenueByCategory: Record<string, number>;
  settings: { bookingFee: number };
}
export interface LiveDailyPoint {
  date: string;
  grossSales: number;
  commission: number;
  bookingFees: number;
}
export interface LiveRefundsReport {
  requestedCount: number;
  refundedCount: number;
  refundedValue: number;
  refundRate: number;
  rows: { id: string; guest: string; eventTitle: string; amount: number; status: string }[];
}
export interface LiveAttendanceReport {
  sold: number;
  checkedIn: number;
  turnoutRate: number;
  rows: { id: string; title: string; sold: number; checkedIn: number }[];
}
function reportQs(city?: string, from?: string, to?: string) {
  const params = new URLSearchParams();
  if (city && city !== 'All') params.set('city', city);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}
export interface LiveGstSource {
  type: 'booking' | 'commission' | 'featured' | 'marketing';
  label: string; count: number; taxableValue: number; cgst: number; sgst: number; igst: number; gstTotal: number;
}
export interface LiveGstInvoiceRow {
  number: string; date: string; type: string; payerName: string; payerBrand: string | null; payerGstin: string | null;
  city: string | null; taxableValue: number; gstPct: number; cgst: number; sgst: number; igst: number; total: number;
}
export interface LiveGstReport {
  month: string;
  sources: LiveGstSource[];
  totals: { taxableValue: number; cgst: number; sgst: number; igst: number; gstTotal: number };
  invoices: LiveGstInvoiceRow[];
}
export interface LiveTcsRow {
  payeeType: 'organizer' | 'venue'; payeeId: string; payeeName: string; gstin: string | null; state: string | null;
  grossValue: number; tcsAmount: number; cgst: number; sgst: number; igst: number;
}
export interface LiveTcsReport {
  month: string;
  rows: LiveTcsRow[];
  totals: { grossValue: number; tcsAmount: number; cgst: number; sgst: number; igst: number };
}
export const liveReports = {
  finance: (city?: string, from?: string, to?: string) => liveFetch<LiveFinance>('/admin/reports/finance' + reportQs(city, from, to)),
  daily: (city?: string, from?: string, to?: string) => liveFetch<LiveDailyPoint[]>('/admin/reports/daily' + reportQs(city, from, to)),
  refunds: (city?: string, from?: string, to?: string) => liveFetch<LiveRefundsReport>('/admin/reports/refunds' + reportQs(city, from, to)),
  attendance: (city?: string, from?: string, to?: string) => liveFetch<LiveAttendanceReport>('/admin/reports/attendance' + reportQs(city, from, to)),
  gst: (month: string) => liveFetch<LiveGstReport>(`/admin/reports/gst?month=${encodeURIComponent(month)}`),
  tcs: (month: string) => liveFetch<LiveTcsReport>(`/admin/reports/tcs?month=${encodeURIComponent(month)}`),
};
export const liveFinance = {
  get: (city?: string) => liveFetch<LiveFinance>('/admin/reports/finance' + reportQs(city)),
};

export const FUNNEL_STAGES = [
  { type: 'event_viewed', label: 'Viewed an event' },
  { type: 'book_clicked', label: 'Clicked "Book"' },
  { type: 'otp_requested', label: 'Requested OTP' },
  { type: 'otp_verified', label: 'Logged in' },
  { type: 'checkout_viewed', label: 'Reached checkout' },
  { type: 'payment_widget_opened', label: 'Opened payment' },
  { type: 'payment_submitted', label: 'Submitted payment' },
  { type: 'booking_completed', label: 'Booking completed' },
] as const;
export interface FunnelStageCount {
  type: string;
  sessions: number;
}
export interface AnalyticsDailyPoint {
  date: string;
  viewed: number;
  completed: number;
  revenue: number;
}
export interface AnalyticsTopEvent {
  eventId: string;
  title: string;
  organizerBrand: string;
  viewed: number;
  completed: number;
  conversionPct: number;
}
export interface AnalyticsBucket {
  label: string;
  sessions: number;
}
export interface AnalyticsHeatCell {
  weekday: number; // 0=Sun..6=Sat, UTC
  hour: number; // 0-23, UTC
  sessions: number;
}
export interface AnalyticsPaymentFailure {
  reason: string;
  count: number;
}
export interface AnalyticsRevenue {
  totalRevenue: number;
  refundedAmount: number;
  bookingCount: number;
  avgOrderValue: number;
}
export interface AnalyticsPromoterAttribution {
  promoterRef: string;
  promoterName: string;
  views: number;
  bookings: number;
  revenue: number;
  commission: number;
}
export interface AnalyticsTicketTierSale {
  tierId: string;
  tierName: string;
  qty: number;
  revenue: number;
}
export interface AnalyticsRevenueBucket {
  label: string;
  bookings: number;
  revenue: number;
}
export interface LiveAnalytics {
  stages: FunnelStageCount[];
  totalEvents: number;
  daily: AnalyticsDailyPoint[];
  topEvents: AnalyticsTopEvent[];
  devices: AnalyticsBucket[];
  browsers: AnalyticsBucket[];
  operatingSystems: AnalyticsBucket[];
  trafficSources: AnalyticsBucket[];
  campaigns: AnalyticsBucket[];
  geographies: AnalyticsBucket[];
  regions: AnalyticsBucket[];
  adPlatforms: AnalyticsBucket[];
  visitorType: AnalyticsBucket[];
  heatmap: AnalyticsHeatCell[];
  paymentFailures: AnalyticsPaymentFailure[];
  revenue: AnalyticsRevenue;
  promoterAttribution: AnalyticsPromoterAttribution[];
  ticketTierSales: AnalyticsTicketTierSale[];
  revenueByAdPlatform: AnalyticsRevenueBucket[];
  revenueByCampaign: AnalyticsRevenueBucket[];
}
export interface AnalyticsRealtime {
  since: string;
  activeSessions: number;
  byType: FunnelStageCount[];
  recent: { type: string; eventTitle: string | null; at: string }[];
}
export interface AnalyticsFilters {
  organizers: { id: string; brandName: string }[];
  cities: string[];
  visitorStates: { code: string; name: string }[];
  visitorCities: string[];
  events: { id: string; title: string; organizerId: string; city: string | null }[];
}
export const liveAnalytics = {
  get: (
    params: {
      from?: string; to?: string; eventId?: string; city?: string; organizerId?: string;
      visitorState?: string; visitorCity?: string; eventScope?: 'live' | 'past' | 'all';
    } = {},
  ) => {
    const q = new URLSearchParams();
    if (params.from) q.set('from', params.from);
    if (params.to) q.set('to', params.to);
    if (params.eventId) q.set('eventId', params.eventId);
    if (params.city) q.set('city', params.city);
    if (params.organizerId) q.set('organizerId', params.organizerId);
    if (params.visitorState) q.set('visitorState', params.visitorState);
    if (params.visitorCity) q.set('visitorCity', params.visitorCity);
    if (params.eventScope) q.set('eventScope', params.eventScope);
    const qs = q.toString();
    return liveFetch<LiveAnalytics>('/admin/analytics' + (qs ? `?${qs}` : ''));
  },
  realtime: () => liveFetch<AnalyticsRealtime>('/admin/analytics/realtime'),
  filters: (eventScope?: 'live' | 'past' | 'all') =>
    liveFetch<AnalyticsFilters>('/admin/analytics/filters' + (eventScope ? `?eventScope=${eventScope}` : '')),
};

/** One row per payee, not per event (2026-09-18) — see
 * PaymentsService.payoutsDue's own comment. Click through to
 * /payments/:payeeType/:payeeId for the event-wise breakdown + bank details
 * + withdrawal tracking. */
export interface LivePayeeDueRow {
  payeeType: 'organizer' | 'venue';
  payeeId: string;
  payeeName: string;
  eventCount: number;
  due: number;
  payeeBalance: number;
}
export type PayoutPipelineStatus = 'requested' | 'received' | 'initiated' | 'processed' | 'complete' | 'rejected';
export interface LivePayoutStatusEvent {
  // 'rejection_resolved' is a follow-up marker (PaymentsService.resolveRejection),
  // not a pipeline stage itself — it can appear in a withdrawal's history
  // after 'rejected' but is never a value of withdrawalStatus.
  id: string; status: PayoutPipelineStatus | 'rejection_resolved'; reason: string | null; utr: string | null; staffEmail: string | null; createdAt: string;
}
export interface LiveWithdrawalRow {
  id: string; payeeType: 'organizer' | 'venue'; payeeId: string; payeeName: string; amount: number;
  status: PayoutPipelineStatus; rejectedReason: string | null; rejectionResolved: boolean; utr: string | null;
  bankLast4: string | null; accountHolderName: string | null; ifsc: string | null; createdAt: string;
}
/** What a withdrawal was built from — each event's own gross/commission/
 * GST/TCS/net as of the moment this specific withdrawal was requested
 * (not "now"). isEarly means the event hadn't ended yet at that point, so
 * this is pre-event confirmed-booking revenue, not the final post-event
 * figure. */
export interface LiveWithdrawalEventBreakdown {
  eventId: string; eventTitle: string; eventDate: string; revenue: number; commission: number | null;
  commissionAmt: number; commissionGstAmount: number; tcsAmount: number; net: number; isEarly: boolean;
}
export interface LivePayeeEventRow {
  id: string; title: string; date: string; organizer: string; payeeType: 'organizer' | 'venue' | null; payeeId: string | null;
  revenue: number; commission: number | null; commissionAmt: number;
  // Added 2026-10-02 — real deductions on top of the bare commission, see
  // common/payout-breakdown.ts. Both 0 whenever the corresponding platform
  // setting is off (TCS defaults off until a real multi-state registration
  // exists).
  commissionGstAmount: number; tcsAmount: number;
  net: number; paidOut: boolean; payoutUtr: string | null;
  payeeBalance: number | null;
}
export interface LivePayeeDetail {
  payeeType: 'organizer' | 'venue'; payeeId: string; payeeName: string; balance: number; dueTotal: number;
  // Every event's own net (post commission/GST/TCS), paid or not, across
  // this payee's whole history — "how much have they ever earned from us",
  // distinct from `balance` which nets out what they've already withdrawn.
  lifetimeEarned: number;
  hasOpenWithdrawal: boolean;
  events: LivePayeeEventRow[];
  withdrawals: (Omit<LiveWithdrawalRow, 'payeeType' | 'payeeId' | 'payeeName'> & {
    statusEvents: LivePayoutStatusEvent[];
    breakdown: LiveWithdrawalEventBreakdown[];
    commissionTotal: number;
    isEarlyPayout: boolean;
  })[];
}
export interface LivePromoterPayoutRow {
  eventId: string; eventTitle: string; eventDate: string; organizerBrand: string;
  promoterId: string; promoterName: string; perHead: number; commission: number; total: number;
  status: 'pending' | 'reminder_sent' | 'received';
}
export const livePayments = {
  due: () => liveFetch<{ rows: LivePayeeDueRow[]; collected: number; commissionKept: number; dueTotal: number }>('/admin/payments/due'),
  /** Flat per-event feed behind /payments/run's bulk tool — see
   * PaymentsService.payoutsDueEvents for why this stays separate from the
   * payee-grouped due() above. */
  dueEvents: () => liveFetch<LivePayeeEventRow[]>('/admin/payments/due-events'),
  /** Everything for one payee in one screen — bank details are fetched
   * separately (liveOrganizers/liveVenues.paymentProfiles, same call the
   * old inline bank-details expander already used), this brings the
   * event-wise commission breakdown and the full withdrawal/status
   * timeline together instead. */
  payeeDetail: (payeeType: 'organizer' | 'venue', payeeId: string) =>
    liveFetch<LivePayeeDetail>(`/admin/payments/payee/${payeeType}/${encodeURIComponent(payeeId)}`),
  /** Records a real transfer you already made yourself — there's no bank
   * integration behind this, so it never moves money or invents a UTR. */
  markPaid: (eventId: string, utr: string) => liveFetch<{ id: string; paidOut: boolean; payoutUtr: string | null }>('/admin/payments/mark-paid', { body: { eventId, utr } }),
  /** Organizer AND venue self-serve ledger withdrawals, merged, each with
   * its real requested→received→initiated→processed→complete (or rejected)
   * status (2026-09-18) — see OrganizerService.withdraw / VenueService.withdraw
   * for where these are born, and PaymentsService.advanceWithdrawal for how
   * they move forward. */
  withdrawalRequests: () => liveFetch<LiveWithdrawalRow[]>('/admin/payments/withdrawal-requests'),
  /** Moves one withdrawal request forward one or more pipeline stages, or
   * rejects it (reason required — the amount is credited straight back to
   * the payee's balance server-side, never just dropped). */
  advanceWithdrawal: (payeeType: 'organizer' | 'venue', id: string, next: { status: PayoutPipelineStatus; utr?: string; reason?: string }) =>
    liveFetch<{ ok: true }>(`/admin/payments/withdrawal-requests/${payeeType}/${id}/advance`, { method: 'POST', body: next }),
  /** Marks a rejected request's underlying issue as actually followed up on
   * (2026-09-18) — separate from the rejection itself, which stays terminal
   * (money's already back in their balance); this is purely "has anyone
   * checked whether the payee fixed whatever caused it." */
  resolveRejection: (payeeType: 'organizer' | 'venue', id: string, note?: string) =>
    liveFetch<{ ok: true }>(`/admin/payments/withdrawal-requests/${payeeType}/${id}/resolve-rejection`, { method: 'POST', body: { note } }),
  /** Every finished event's own revenue/commission/payout, all-time — not
   * just what's currently due. See PaymentsService.allEventsPayout for why
   * it doesn't return its own "paid out" total (the one real all-time
   * figure lives in Payments.tsx, computed from the withdrawal ledger). */
  allEventsPayout: () => liveFetch<{ rows: LivePayeeEventRow[]; collected: number; commissionKept: number }>('/admin/payments/all-events'),
  /** Organizer -> promoter money, platform-wide — same real transfer-happens-
   * outside-Prebooze caveat as everything else here; status is whatever the
   * promoter has self-attested (PromoterEventSettlement), admin can't mark it. */
  promoterPayouts: () => liveFetch<LivePromoterPayoutRow[]>('/admin/payments/promoter-payouts'),
  /** Prebooze's OWN promoter-referral commission (2026-09-02) — a separate
   * money flow Prebooze itself owes directly, unrelated to promoterPayouts
   * above (organizer-funded, self-attested). Grouped per-promoter, not
   * per-event — "mark paid" clears every currently-unpaid booking for that
   * promoter at once. */
  platformCommissionDue: () => liveFetch<{ promoterId: string; promoterName: string; due: number }[]>('/admin/payments/promoter-platform-commission-due'),
  markPlatformCommissionPaid: (promoterId: string) => liveFetch<{ ok: true; bookingsMarked: number }>(`/admin/payments/promoter-platform-commission/${promoterId}/mark-paid`, { method: 'POST' }),
};

export interface LiveTxPayeeSummary {
  // 'platform' (2026-10-04) is the synthetic "Prebooze (platform income)"
  // row — its own real commission+fee income, additive alongside every
  // real organizer/venue row, not a real payee. Excluded from `totals`.
  payeeType: 'organizer' | 'venue' | 'platform'; payeeId: string; payeeName: string;
  salesCount: number; salesTotal: number;
  refundsCount: number; refundsTotal: number; commissionReversed: number; pendingRefundsCount: number;
  net: number;
}
export interface LiveTxEventRow {
  eventId: string; eventTitle: string; eventDate: string;
  salesCount: number; salesTotal: number;
  refundsCount: number; refundsTotal: number; commissionReversed: number; pendingRefundsCount: number;
  net: number;
}
export interface LiveTxSaleRow { id: string; guest: string; amount: number; commission: number; net: number; createdAt: string }
export interface LiveTxRefundRow {
  id: string; guest: string; amount: number; commissionReversed: number; net: number;
  status: 'refund_requested' | 'refunded'; refundedTo: string | null; failed: boolean; createdAt: string;
}

/** Standalone Transactions section (2026-09-18) — deliberately its own admin
 * module, not part of "Payments & payouts": a sale/refund ledger view never
 * touches who gets paid or when, it's a different concern. Grouped by payee
 * → that payee's events → a specific event's real Sales/Refunds tabs (built
 * off `Booking` rows, not the ledger, so a refund can show exactly how much
 * commission it gave up with zero derivation — see TransactionsService). */
export const liveTransactions = {
  payeesSummary: (from?: string, to?: string) => {
    const q = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
    return liveFetch<{ rows: LiveTxPayeeSummary[]; totals: { salesTotal: number; refundsTotal: number; net: number } }>(`/admin/transactions${q ? `?${q}` : ''}`);
  },
  payeeEvents: (payeeType: 'organizer' | 'venue' | 'platform', payeeId: string, from?: string, to?: string) => {
    const q = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
    return liveFetch<{ payeeName: string; rows: LiveTxEventRow[] }>(`/admin/transactions/payee/${payeeType}/${encodeURIComponent(payeeId)}${q ? `?${q}` : ''}`);
  },
  eventTransactions: (eventId: string) =>
    liveFetch<{ eventTitle: string; sales: LiveTxSaleRow[]; refunds: LiveTxRefundRow[] }>(`/admin/transactions/event/${encodeURIComponent(eventId)}`),
};

export const LEAD_SOURCES = ['Instagram', 'WhatsApp', 'Phone call', 'Referral / walk-in', 'Website inquiry', 'Other social', 'Other'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const LEAD_STAGES = ['New', 'Contacted', 'Interested', 'Negotiating', 'Signed up', 'Declined'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export interface LeadActivity {
  id: string;
  leadId: string;
  text: string;
  createdAt: string;
}
export type LeadRole = 'organizer' | 'venue' | 'promoter' | 'lineup';
export const LEAD_ROLES: LeadRole[] = ['organizer', 'venue', 'promoter', 'lineup'];
export interface Lead {
  id: string;
  name: string;
  role: LeadRole;
  source: string;
  contact: string | null;
  alternateContact: string | null;
  email: string | null;
  contactPerson: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  eventType: string | null;
  stage: string;
  followUpAt: string | null;
  followUpDone: boolean;
  assignedToId: string | null;
  assignedTo: { id: string; name: string } | null;
  organizerId: string | null;
  organizer: { id: string; brandName: string; username: string } | null;
  venueId: string | null;
  venue: { id: string; name: string } | null;
  promoterId: string | null;
  promoter: { id: string; slug: string; name: string } | null;
  lineupId: string | null;
  lineup: { id: string; slug: string; name: string } | null;
  activities: LeadActivity[];
  createdAt: string;
  updatedAt: string;
}
export interface LeadOrganizerHit {
  id: string;
  brandName: string;
  username: string;
  city: string;
}
export interface LeadDirectoryHit {
  id: string;
  name: string;
  city: string;
}
/** Sales pipeline across every outreach channel — organizer/venue/promoter/
 * line-up leads all share this one Kanban, distinguished by `role`.
 * `link-*` is a manual, staff-picked match (no reliable way to auto-match a
 * scribbled phone number or IG handle to the account someone actually signs
 * up with), which is what makes it possible to later ask "which source
 * actually converts." */
interface LeadWriteFields {
  name: string;
  role?: LeadRole;
  source: string;
  contact?: string;
  alternateContact?: string;
  email?: string;
  contactPerson?: string;
  country?: string;
  state?: string;
  city?: string;
  eventType?: string;
  assignedToId?: string;
  followUpAt?: string;
}
export const liveLeads = {
  list: () => liveFetch<Lead[]>('/admin/leads'),
  get: (id: string) => liveFetch<Lead>(`/admin/leads/${id}`),
  create: (body: LeadWriteFields) => liveFetch<Lead>('/admin/leads', { body }),
  update: (
    id: string,
    body: Partial<Omit<LeadWriteFields, 'assignedToId' | 'followUpAt' | 'role'>> & { stage?: string; assignedToId?: string | null; followUpAt?: string | null },
  ) => liveFetch<Lead>(`/admin/leads/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/leads/${id}`, { method: 'DELETE' }),
  addActivity: (id: string, text: string) => liveFetch<LeadActivity>(`/admin/leads/${id}/activity`, { body: { text } }),
  searchOrganizers: (q: string) => liveFetch<LeadOrganizerHit[]>(`/admin/leads/organizer-search?q=${encodeURIComponent(q)}`),
  searchVenues: (q: string) => liveFetch<LeadDirectoryHit[]>(`/admin/leads/venue-search?q=${encodeURIComponent(q)}`),
  searchPromoters: (q: string) => liveFetch<(LeadDirectoryHit & { slug: string })[]>(`/admin/leads/promoter-search?q=${encodeURIComponent(q)}`),
  searchLineups: (q: string) => liveFetch<(LeadDirectoryHit & { slug: string })[]>(`/admin/leads/lineup-search?q=${encodeURIComponent(q)}`),
  linkOrganizer: (id: string, organizerId: string) => liveFetch<Lead>(`/admin/leads/${id}/link-organizer`, { body: { organizerId } }),
  linkVenue: (id: string, venueId: string) => liveFetch<Lead>(`/admin/leads/${id}/link-venue`, { body: { venueId } }),
  linkPromoter: (id: string, promoterId: string) => liveFetch<Lead>(`/admin/leads/${id}/link-promoter`, { body: { promoterId } }),
  linkLineup: (id: string, lineupId: string) => liveFetch<Lead>(`/admin/leads/${id}/link-lineup`, { body: { lineupId } }),
  /** Real onboarding-link send (email is guaranteed-delivered; WhatsApp is
   * best-effort until the new 'lead_onboarding_invite' AiSensy campaign is
   * approved — see LeadsService.sendOnboardingLink). */
  sendOnboarding: (id: string, channels: { email?: boolean; whatsapp?: boolean }) =>
    liveFetch<{ ok: true; sent: string[] }>(`/admin/leads/${id}/send-onboarding`, { body: channels }),
};

export interface HelpTicketReply {
  id: string;
  message: string;
  createdAt: string;
  fromStaffId: string | null;
  fromUserId: string | null;
  fromStaff: { name: string } | null;
}
export interface HelpTicket {
  id: string;
  userId: string | null;
  name: string | null;
  email: string | null;
  role: string;
  topic: string;
  subject: string;
  message: string;
  status: 'open' | 'resolved';
  createdAt: string;
  user: { name: string; phone: string; email?: string } | null;
  replies?: HelpTicketReply[];
  _count?: { replies: number };
}
export const liveSupportTickets = {
  list: (status?: string) => liveFetch<HelpTicket[]>(`/admin/help-tickets${status && status !== 'all' ? `?status=${status}` : ''}`),
  get: (id: string) => liveFetch<HelpTicket>(`/admin/help-tickets/${id}`),
  reply: (id: string, message: string) => liveFetch<HelpTicketReply>(`/admin/help-tickets/${id}/reply`, { body: { message } }),
  setStatus: (id: string, status: 'open' | 'resolved') => liveFetch<HelpTicket>(`/admin/help-tickets/${id}`, { method: 'PATCH', body: { status } }),
};

export interface LiveLedgerEntry {
  id: string;
  kind: 'income' | 'expense';
  category: string;
  amount: number;
  note: string | null;
  auto: boolean;
  createdAt: string;
}
export const liveLedger = {
  list: (kind?: 'income' | 'expense') => liveFetch<{ entries: LiveLedgerEntry[]; totalIncome: number; totalExpense: number; net: number }>('/admin/ledger' + (kind ? `?kind=${kind}` : '')),
  addEntry: (body: { kind: 'income' | 'expense'; category: string; amount: number; note?: string }) => liveFetch<LiveLedgerEntry>('/admin/ledger', { body }),
  removeEntry: (id: string) => liveFetch<{ ok: true }>(`/admin/ledger/${id}`, { method: 'DELETE' }),
  categories: () => liveFetch<{ income: string[]; expense: string[] }>('/admin/ledger/categories'),
  addCategory: (kind: 'income' | 'expense', name: string) => liveFetch<unknown>('/admin/ledger/categories', { body: { kind, name } }),
};

export interface LiveSettlement {
  id: string;
  amount: number;
  status: string;
  utr: string | null;
  settledAt: string;
}
export interface LiveSettlementPayment {
  paymentId: string;
  amount: number;
  razorpayCut: number;
  gstCut: number;
  net: number;
  paidAt: string;
  bookingId: string | null;
  guestName: string | null;
  eventTitle: string | null;
}
export interface LiveSettlementDetail {
  settlement: LiveSettlement;
  payments: LiveSettlementPayment[];
  grossTotal: number;
  razorpayCutTotal: number;
  gstCutTotal: number;
  feeTotal: number;
}
// Real, automatic PhonePe settlement batches — fed by PhonePe's own
// settlement.initiated/processed/attempt.failed webhooks, no CSV needed
// (see PhonePeWebhookController / SettlementsService.upsertPhonePeSettlement).
export interface LivePhonePeSettlement {
  id: string; // PhonePe's settlementId
  amount: number; // ₹
  state: 'INITIATED' | 'PROCESSED' | 'ATTEMPT_FAILED' | string;
  utr: string | null;
  lastAttemptErrorCode: string | null;
  lastAttemptErrorDescription: string | null;
  settledAt: string;
}
export const liveSettlements = {
  // Cached data only — synced daily by CronService.settlementSyncTick, not
  // fetched live from Razorpay on every page load (a full backfill re-sync
  // would be a slow first request, and there's no reason to re-hit their
  // API more often than settlements actually change).
  list: () => liveFetch<{ settlements: LiveSettlement[]; total: number }>('/admin/settlements'),
  detail: (id: string) => liveFetch<LiveSettlementDetail>(`/admin/settlements/${encodeURIComponent(id)}`),
  listPhonePe: () =>
    liveFetch<{ settlements: any[]; total: number; auto: LivePhonePeSettlement[]; autoTotal: number }>('/admin/settlements/phonepe/list'),
  detailPhonePe: (id: string) => liveFetch<any>(`/admin/settlements/phonepe/${encodeURIComponent(id)}`),
  // Multipart, so it can't go through liveFetch (JSON-only) — same real
  // pattern as liveMedia.upload. Real bug fixed 2026-09-24: Settlements.tsx
  // used to call `fetch('/admin/settlements/phonepe/import', ...)` with a
  // bare relative path instead of `${API_URL}/...`, which actually hit
  // admin.prebooze.com's own SPA (no such route there) instead of
  // api.prebooze.com — the SPA's index.html came back as the "response,"
  // and `response.json()` on that HTML produced the "Unexpected token '<'"
  // error a real user hit trying to upload a real settlement CSV.
  importPhonePe: async (file: File): Promise<{
    recordsImported: number; recordsLinked: number; skippedRefunds: number; skippedNotCompleted: number;
    totalAmount: number; totalFee: number; totalGST: number;
  }> => {
    const token = getLiveToken();
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${API_URL}/admin/settlements/phonepe/import`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new LiveApiError(res.status, body?.message || 'Upload failed');
    }
    return res.json();
  },
};

export const PERM_MODULES = [
  'Dashboard', 'Events & approvals', 'Event commission (per event)', 'Bookings', 'Refunds',
  'Payments & payouts', 'Financial reports', 'Invoices', 'Transactions', 'Customers', 'Organizers', 'Promoters', 'Lineups', 'Venues',
  'Verifications (KYC)', 'Reviews', 'Locations', 'Abandoned carts', 'Featured', 'Marketing campaigns', 'Content',
  'Careers', 'Reels', 'Promo codes', 'Gate check-in', 'Analytics', 'Leads', 'Support tickets', 'Push notifications',
  'Sales calling',
] as const;
export type PermKey = 'view' | 'edit' | 'approve';
export type Perms = Record<string, Record<PermKey, boolean>>;

export interface LiveStaff {
  id: string;
  email: string;
  name: string;
  roleName: string;
  city: string | null;
  phone: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  leadRoleScope: string[];
}
export const liveStaff = {
  list: () => liveFetch<LiveStaff[]>('/admin/staff'),
  create: (body: { email: string; name?: string; roleName: string; city?: string; phone?: string }) =>
    liveFetch<LiveStaff & { tempPassword: string }>('/admin/staff', { body }),
  updateRole: (id: string, roleName: string) => liveFetch<LiveStaff>(`/admin/staff/${id}`, { method: 'PATCH', body: { roleName } }),
  setLeadRoleScope: (id: string, roles: string[]) => liveFetch<LiveStaff>(`/admin/staff/${id}/lead-scope`, { method: 'PATCH', body: { roles } }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/staff/${id}`, { method: 'DELETE' }),
};

export interface LiveRole {
  permissions: Perms;
  // Whether this role automatically gets access to admin features added
  // *after* it was created (Owner/Manager-style "broad" role) instead of a
  // new module silently staying invisible until someone remembers to
  // backfill every existing role — see StaffRole.defaultOpen.
  defaultOpen: boolean;
}
export const liveRoles = {
  list: () => liveFetch<Record<string, LiveRole>>('/admin/roles'),
  add: (name: string, defaultOpen?: boolean) => liveFetch<unknown>('/admin/roles', { body: { name, defaultOpen } }),
  setPerm: (name: string, module: string, key: PermKey, value: boolean) =>
    liveFetch<unknown>(`/admin/roles/${encodeURIComponent(name)}`, { method: 'PATCH', body: { module, key, value } }),
  setDefaultOpen: (name: string, value: boolean) =>
    liveFetch<unknown>(`/admin/roles/${encodeURIComponent(name)}/default-open`, { method: 'PATCH', body: { value } }),
  remove: (name: string) => liveFetch<{ ok: true }>(`/admin/roles/${encodeURIComponent(name)}`, { method: 'DELETE' }),
};

export interface LiveSettings {
  bookingFee: number;
  gstPct: number;
  gstEnabled: boolean;
  gstin: string | null;
  commissionGstPct: number;
  tcsEnabled: boolean;
  tcsPct: number;
  feeLabel: string;
  absorbedBy: string;
  payoutDay: string;
  autoPayout: boolean;
  weeklyEmail: boolean;
  whatsappAlerts: boolean;
  require2fa: boolean;
  maintenanceMode: boolean;
  salesPaused: boolean;
  comingSoonMode: boolean;
  socials: { instagram: string; x: string; youtube: string; whatsapp: string; facebook: string };
  siteSeo: Seo;
  contact: { email: string; phone: string; address: string; organizerEmail: string };
  footerCopyright: string;
  logoUrl: string | null;
  faviconUrl: string | null;
}
export const liveSettings = {
  get: () => liveFetch<LiveSettings>('/admin/settings'),
  update: (body: Partial<LiveSettings>) => liveFetch<LiveSettings>('/admin/settings', { method: 'PATCH', body }),
};

/** The public branding fields only, via the same unauthenticated GET /settings
 * prebooze-web's usePlatformInfo already reads — lets pre-login admin pages
 * (Login) show the admin-uploaded logo without needing a staff session yet. */
export const livePublicBranding = {
  get: () => liveFetch<{ logoUrl: string | null; faviconUrl: string | null }>('/settings'),
};

export interface LiveBanner {
  id: string; title: string; statusLabel: string; heading: string | null; description: string | null;
  ctaLabel: string | null; ctaLink: string | null; imageUrl: string | null; active: boolean; sort: number;
  // Scopes it to that city's homepage only — null (the default, and every
  // banner created before this field existed) shows everywhere.
  city: string | null;
}
export interface LiveBlogCategory { id: string; name: string; bannerUrl: string | null; seo: Seo | null; }
export interface LiveBlog {
  id: string; title: string; meta: string; status: string; category: string | null;
  content: string | null; bannerUrl: string | null; seo: Seo | null; createdAt: string; updatedAt: string;
}
export interface LiveSitePage { slug: string; title: string; content: string | null; navGroup: string | null; seo: Seo | null; }
export interface LiveTestimonial { id: string; author: string; location: string; rating: number; quote: string; featured: boolean; }
export interface LiveFaq { id: string; question: string; answer: string; audience: string; sort: number; }
export interface LivePolicy { id: string; title: string; slug: string; sections: { heading: string; body: string }[]; seo: Seo | null; updatedAt: string; }
export interface LiveMenu { header: { label: string; to: string }[]; footer: { title: string; links: { label: string; to: string }[] }[]; }

export const liveBanners = {
  list: () => liveFetch<LiveBanner[]>('/admin/banners'),
  create: (body: { title: string; heading?: string; description?: string; ctaLabel?: string; ctaLink?: string; imageUrl?: string; statusLabel?: string; active?: boolean; city?: string | null }) =>
    liveFetch<LiveBanner>('/admin/banners', { body }),
  update: (id: string, body: Partial<LiveBanner>) => liveFetch<LiveBanner>(`/admin/banners/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/banners/${id}`, { method: 'DELETE' }),
};
export const liveBlogCategories = {
  list: () => liveFetch<LiveBlogCategory[]>('/admin/blog-categories'),
  create: (body: { name: string; bannerUrl?: string; seo?: Seo }) => liveFetch<LiveBlogCategory>('/admin/blog-categories', { body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/blog-categories/${id}`, { method: 'DELETE' }),
};
export const liveBlogs = {
  list: () => liveFetch<LiveBlog[]>('/admin/blogs'),
  create: (body: { title: string; status?: string; category?: string; content?: string; bannerUrl?: string; seo?: Seo; meta?: string }) =>
    liveFetch<LiveBlog>('/admin/blogs', { body }),
  update: (id: string, body: Partial<LiveBlog>) => liveFetch<LiveBlog>(`/admin/blogs/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/blogs/${id}`, { method: 'DELETE' }),
};
export const livePages = {
  list: () => liveFetch<LiveSitePage[]>('/admin/pages'),
  create: (body: { slug: string; title: string; content?: string; navGroup?: string; seo?: Seo }) => liveFetch<LiveSitePage>('/admin/pages', { body }),
  update: (slug: string, body: Partial<LiveSitePage>) => liveFetch<LiveSitePage>(`/admin/pages/${encodeURIComponent(slug)}`, { method: 'PATCH', body }),
  remove: (slug: string) => liveFetch<{ ok: true }>(`/admin/pages/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
};
export const liveTestimonials = {
  list: () => liveFetch<LiveTestimonial[]>('/admin/testimonials'),
  create: (body: { author: string; location: string; rating: number; quote: string }) => liveFetch<LiveTestimonial>('/admin/testimonials', { body }),
  update: (id: string, body: Partial<LiveTestimonial>) => liveFetch<LiveTestimonial>(`/admin/testimonials/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/testimonials/${id}`, { method: 'DELETE' }),
};
export const liveFaqs = {
  list: () => liveFetch<LiveFaq[]>('/admin/faqs'),
  create: (body: { question: string; answer: string; audience: string }) => liveFetch<LiveFaq>('/admin/faqs', { body }),
  update: (id: string, body: Partial<LiveFaq>) => liveFetch<LiveFaq>(`/admin/faqs/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/faqs/${id}`, { method: 'DELETE' }),
};
export const livePolicies = {
  list: () => liveFetch<LivePolicy[]>('/admin/policies'),
  create: (body: { title: string; slug: string; sections?: { heading: string; body: string }[]; seo?: Seo }) => liveFetch<LivePolicy>('/admin/policies', { body }),
  update: (id: string, body: { sections?: { heading: string; body: string }[]; seo?: Seo }) => liveFetch<LivePolicy>(`/admin/policies/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/policies/${id}`, { method: 'DELETE' }),
};
export const liveMenu = {
  get: () => liveFetch<LiveMenu>('/admin/menu'),
  update: (body: LiveMenu) => liveFetch<LiveMenu>('/admin/menu', { method: 'PATCH', body }),
};

export interface LiveCategory { name: string; icon: string; imageUrl: string | null; seo: Seo | null; subs: string[]; sort: number; }
export const liveCategories = {
  list: () => liveFetch<LiveCategory[]>('/admin/categories'),
  add: (name: string, icon?: string) => liveFetch<LiveCategory>('/admin/categories', { body: { name, icon } }),
  update: (name: string, body: { icon?: string; imageUrl?: string; seo?: Seo; subs?: string[]; sort?: number }) =>
    liveFetch<LiveCategory>(`/admin/categories/${encodeURIComponent(name)}`, { method: 'PATCH', body }),
  remove: (name: string) => liveFetch<{ ok: true }>(`/admin/categories/${encodeURIComponent(name)}`, { method: 'DELETE' }),
};

export interface LiveTrendingTerm { term: string; sort: number; }
export const liveTrending = {
  list: () => liveFetch<LiveTrendingTerm[]>('/admin/trending'),
  add: (term: string) => liveFetch<LiveTrendingTerm>('/admin/trending', { body: { term } }),
  reorder: (term: string, sort: number) =>
    liveFetch<LiveTrendingTerm>(`/admin/trending/${encodeURIComponent(term)}`, { method: 'PATCH', body: { sort } }),
  remove: (term: string) => liveFetch<{ ok: true }>(`/admin/trending/${encodeURIComponent(term)}`, { method: 'DELETE' }),
};

export type LiveBroadcastAudienceType = 'city' | 'event' | 'follow';
export interface LiveBroadcastLog {
  id: string;
  title: string;
  message: string;
  audienceType: LiveBroadcastAudienceType;
  city: string | null;
  eventSlug: string | null;
  followeeKey: string | null;
  audienceCount: number;
  sentCount: number;
  status: 'scheduled' | 'sent' | 'failed';
  scheduledFor: string | null;
  sentAt: string | null;
  createdAt: string;
}
export interface LiveBroadcastAudienceBreakdown {
  count: number;
  installedTotal: number;
  cityUserTotal?: number;
}
export const liveBroadcast = {
  audience: (q: { audienceType?: LiveBroadcastAudienceType; city?: string; eventSlug?: string; followeeKey?: string }) => {
    const p = new URLSearchParams();
    if (q.audienceType) p.set('audienceType', q.audienceType);
    if (q.city) p.set('city', q.city);
    if (q.eventSlug) p.set('eventSlug', q.eventSlug);
    if (q.followeeKey) p.set('followeeKey', q.followeeKey);
    const qs = p.toString();
    return liveFetch<LiveBroadcastAudienceBreakdown>(`/admin/broadcast/audience${qs ? `?${qs}` : ''}`);
  },
  history: () => liveFetch<LiveBroadcastLog[]>('/admin/broadcast/history'),
  send: (body: { title: string; message: string; audienceType?: LiveBroadcastAudienceType; city?: string; eventSlug?: string; followeeKey?: string; scheduledFor?: string }) =>
    liveFetch<{ sent: number; scheduled: boolean }>('/admin/broadcast', { body }),
};

export interface LiveVenueType { name: string; icon: string | null; sort: number; events: number; }
export const liveVenueTypes = {
  list: () => liveFetch<LiveVenueType[]>('/admin/venue-types'),
  add: (name: string, icon?: string) => liveFetch<LiveVenueType>('/admin/venue-types', { body: { name, icon } }),
  update: (name: string, body: { icon?: string; sort?: number }) =>
    liveFetch<LiveVenueType>(`/admin/venue-types/${encodeURIComponent(name)}`, { method: 'PATCH', body }),
  remove: (name: string) => liveFetch<{ ok: true }>(`/admin/venue-types/${encodeURIComponent(name)}`, { method: 'DELETE' }),
};

export interface LiveAmenity { name: string; icon: string | null; sort: number; venues: number; }
export const liveAmenities = {
  list: () => liveFetch<LiveAmenity[]>('/admin/amenities'),
  add: (name: string, icon?: string) => liveFetch<LiveAmenity>('/admin/amenities', { body: { name, icon } }),
  update: (name: string, body: { icon?: string; sort?: number }) =>
    liveFetch<LiveAmenity>(`/admin/amenities/${encodeURIComponent(name)}`, { method: 'PATCH', body }),
  remove: (name: string) => liveFetch<{ ok: true }>(`/admin/amenities/${encodeURIComponent(name)}`, { method: 'DELETE' }),
};

export interface LivePromo {
  id: string;
  code: string;
  type: 'percent' | 'flat';
  value: number;
  maxDiscount: number | null;
  usageLimit: number;
  used: number;
  perUserLimit: number;
  eventScope: string;
  validTill: string;
  firstTimeOnly: boolean;
  gender: string;
  description: string | null;
  status: string;
  // null = web + app, 'app' = app only, 'web' = website only. See
  // prebooze-api's Coupon.platformRestriction schema comment.
  platformRestriction: 'app' | 'web' | null;
}
export const livePromos = {
  list: () => liveFetch<LivePromo[]>('/admin/promos'),
  create: (body: {
    code: string; type: 'percent' | 'flat'; value: number; maxDiscount?: number; usageLimit?: number;
    perUserLimit?: number; eventScope?: string; validTill?: string; firstTimeOnly?: boolean; gender?: string; description?: string;
    platformRestriction?: 'app' | 'web' | null;
  }) => liveFetch<LivePromo>('/admin/promos', { body }),
  update: (code: string, body: {
    value?: number; maxDiscount?: number; usageLimit?: number; perUserLimit?: number; eventScope?: string;
    validTill?: string; firstTimeOnly?: boolean; gender?: string; status?: 'active' | 'paused'; description?: string;
    platformRestriction?: 'app' | 'web' | null;
  }) => liveFetch<LivePromo>(`/admin/promos/${code}`, { method: 'PATCH', body }),
  remove: (code: string) => liveFetch<{ ok: true }>(`/admin/promos/${code}`, { method: 'DELETE' }),
};

export interface LiveReel {
  id: string; title: string; hue: number; active: boolean; videoUrl: string | null; posterUrl: string | null;
  // city scopes it to that city's homepage only (null = shows everywhere,
  // the original/default behavior); ctaLink is the admin-typed "Book now"
  // link — see content.service.ts's reels() own doc comment on how this
  // combines with a paid reel's eventId-resolved link.
  city: string | null; ctaLink: string | null;
}
export const liveReels = {
  list: () => liveFetch<LiveReel[]>('/admin/reels'),
  create: (body: { title: string; videoUrl?: string; posterUrl?: string; city?: string; ctaLink?: string }) => liveFetch<LiveReel>('/admin/reels', { body }),
  update: (id: string, body: { title?: string; videoUrl?: string; posterUrl?: string; city?: string | null; ctaLink?: string | null }) =>
    liveFetch<LiveReel>(`/admin/reels/${id}`, { method: 'PATCH', body }),
  toggle: (id: string) => liveFetch<LiveReel>(`/admin/reels/${id}/toggle`, { method: 'POST' }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/reels/${id}`, { method: 'DELETE' }),
};

export interface LiveReview { id: string; rating: number; text: string; createdAt: string; user: { name: string; phone: string }; organizerId: string; organizerName: string; }
export const liveReviews = {
  list: (organizerId?: string) => liveFetch<LiveReview[]>('/admin/reviews' + (organizerId ? `?organizerId=${organizerId}` : '')),
  update: (id: string, body: { rating?: number; text?: string }) => liveFetch<LiveReview>(`/admin/reviews/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/reviews/${id}`, { method: 'DELETE' }),
};

export interface LiveCity { name: string; icon: string | null; top: boolean; enabled: boolean; }
export interface LiveState { id: string; name: string; enabled: boolean; cities: LiveCity[]; }
export interface LiveCountry { id: string; name: string; enabled: boolean; states: LiveState[]; }
export const liveLocations = {
  tree: () => liveFetch<LiveCountry[]>('/admin/locations'),
  addCountry: (name: string) => liveFetch<LiveCountry>('/admin/locations/countries', { body: { name } }),
  addState: (countryId: string, name: string) => liveFetch<LiveState>('/admin/locations/states', { body: { countryId, name } }),
  addCity: (stateId: string, name: string) => liveFetch<LiveCity>('/admin/locations/cities', { body: { stateId, name } }),
  toggleCountry: (id: string) => liveFetch<{ ok: true; enabled: boolean }>(`/admin/locations/countries/${id}/toggle`, { method: 'POST' }),
  toggleState: (id: string) => liveFetch<{ ok: true; enabled: boolean }>(`/admin/locations/states/${id}/toggle`, { method: 'POST' }),
  toggleCity: (name: string) => liveFetch<LiveCity>(`/admin/locations/cities/${encodeURIComponent(name)}/toggle`, { method: 'POST' }),
  updateCity: (name: string, patch: { icon?: string; top?: boolean }) => liveFetch<LiveCity>(`/admin/locations/cities/${encodeURIComponent(name)}`, { method: 'PATCH', body: patch }),
  removeCountry: (id: string) => liveFetch<{ ok: true }>(`/admin/locations/countries/${id}`, { method: 'DELETE' }),
  removeState: (id: string) => liveFetch<{ ok: true }>(`/admin/locations/states/${id}`, { method: 'DELETE' }),
  removeCity: (name: string) => liveFetch<{ ok: true }>(`/admin/locations/cities/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  // Flattened, sorted, enabled-only city names — the shape a plain <select>
  // needs. Shared by BannerEdit.tsx and Reels.tsx's own city pickers rather
  // than each re-flattening tree() itself.
  enabledCityNames: async (): Promise<string[]> => {
    const tree = await liveLocations.tree();
    const names = tree.flatMap((c) => c.states.flatMap((s) => s.cities.filter((city) => city.enabled).map((city) => city.name)));
    return [...new Set(names)].sort();
  },
};

export interface LiveJob { id: string; title: string; team: string; loc: string; type: string; status: string; about: string; }
export interface LiveApplicant { id: string; jobId: string; name: string; email: string; phone: string; note: string; cv?: string | null; appliedAt: string; }
export interface LiveCareerTeam { name: string }
export const liveCareers = {
  listJobs: () => liveFetch<LiveJob[]>('/admin/careers/jobs'),
  createJob: (body: { title: string; team?: string; loc?: string; type?: string; about?: string }) => liveFetch<LiveJob>('/admin/careers/jobs', { body }),
  updateJob: (id: string, patch: { title?: string; team?: string; loc?: string; type?: string; about?: string }) =>
    liveFetch<LiveJob>(`/admin/careers/jobs/${id}`, { method: 'PATCH', body: patch }),
  toggleJob: (id: string) => liveFetch<LiveJob>(`/admin/careers/jobs/${id}/toggle`, { method: 'POST' }),
  removeJob: (id: string) => liveFetch<{ ok: true }>(`/admin/careers/jobs/${id}`, { method: 'DELETE' }),
  listApplicants: (jobId?: string) => liveFetch<LiveApplicant[]>('/admin/careers/applicants' + (jobId ? `?jobId=${jobId}` : '')),
  listTeams: () => liveFetch<LiveCareerTeam[]>('/admin/careers/teams'),
  addTeam: (name: string) => liveFetch<LiveCareerTeam>('/admin/careers/teams', { body: { name } }),
};

export interface LiveReferralRow {
  code: string;
  referrer: string;
  referrerPhone: string;
  referee: string;
  refereePhone: string;
  status: string;
  createdAt: string;
}
export interface LiveReferralAnalytics {
  totalReferrals: number;
  qualified: number;
  conversion: number;
  creditsIssued: number;
  topReferrers: { name: string; joined: number; qualified: number }[];
  referrals: LiveReferralRow[];
}
export const liveReferrals = {
  analytics: () => liveFetch<LiveReferralAnalytics>('/admin/referrals'),
  rates: () => liveFetch<{ referee: number; referrer: number }>('/admin/referrals/rates'),
  updateRates: (body: { referee?: number; referrer?: number }) => liveFetch<{ referee: number; referrer: number }>('/admin/referrals/rates', { method: 'PATCH', body }),
};

export interface LiveInvoice {
  id: string;
  number: string;
  type: string;
  role: string;
  refId: string;
  payerName: string;
  payerEmail: string | null;
  payerPhone: string | null;
  payerBrand: string | null;
  payerGstin: string | null;
  payerPan: string | null;
  city: string | null;
  description: string;
  subtotal: number;
  fee: number;
  discount: number;
  walletCredit: number;
  gstPct: number;
  gstAmount: number;
  igstAmount: number;
  total: number;
  status: string;
  issuedAt: string;
  lastSentAt: string | null;
}
export const liveInvoices = {
  list: (filters?: { role?: string; city?: string; type?: string; from?: string; to?: string }) => {
    const q = new URLSearchParams();
    Object.entries(filters ?? {}).forEach(([k, v]) => { if (v) q.set(k, v); });
    const qs = q.toString();
    return liveFetch<LiveInvoice[]>('/admin/invoices' + (qs ? `?${qs}` : ''));
  },
  get: (id: string) => liveFetch<LiveInvoice>(`/admin/invoices/${id}`),
  downloadPdf: async (id: string, filename: string) => {
    const token = getLiveToken();
    const res = await fetch(`${API_URL}/admin/invoices/${id}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new LiveApiError(res.status, 'Failed to download PDF');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },
  resendEmail: (id: string) => liveFetch<{ ok: true }>(`/admin/invoices/${id}/resend-email`, { method: 'POST' }),
  resendWhatsapp: (id: string) => liveFetch<{ ok: true }>(`/admin/invoices/${id}/resend-whatsapp`, { method: 'POST' }),
};

export interface LiveEmailTemplate {
  id: string;
  name: string;
  category: string;
  trigger: string;
  tokens: string[];
  hasCta: boolean;
  ctaLabel?: string;
  subject: string;
  bodyHtml: string;
  defaultSubject: string;
  defaultBody: string;
  customized: boolean;
  custom: boolean;
}
export const liveEmailTemplates = {
  list: () => liveFetch<LiveEmailTemplate[]>('/admin/email-templates'),
  create: (body: { name: string; subject: string; bodyHtml: string }) => liveFetch<LiveEmailTemplate>('/admin/email-templates', { body }),
  preview: (id: string) => liveFetch<{ subject: string; html: string }>(`/admin/email-templates/${id}/preview`),
  update: (id: string, patch: { subject?: string; bodyHtml?: string }) => liveFetch<LiveEmailTemplate>(`/admin/email-templates/${id}`, { method: 'PATCH', body: patch }),
  reset: (id: string) => liveFetch<{ ok: true }>(`/admin/email-templates/${id}`, { method: 'DELETE' }),
  sendNow: (id: string, to: string) => liveFetch<{ ok: true }>(`/admin/email-templates/${id}/send`, { method: 'POST', body: { to } }),
};

export interface LiveGuestListEntry {
  id: string;
  eventId: string;
  name: string;
  phone: string;
  plusOnes: number;
  companions: { name: string; phone: string }[];
  addedBy: string;
  arrived: boolean;
}
export const liveGuestList = {
  list: (eventId: string) => liveFetch<{ entries: LiveGuestListEntry[]; namesCount: number; totalHeads: number; arrived: number }>(`/admin/events/${eventId}/guest-list`),
  add: (eventId: string, body: { name: string; phone: string; plusOnes?: number; companions?: { name: string; phone: string }[] }) =>
    liveFetch<LiveGuestListEntry>(`/admin/events/${eventId}/guest-list`, { body }),
  toggleArrived: (id: string) => liveFetch<LiveGuestListEntry>(`/admin/guest-list/${id}/toggle-arrived`, { method: 'POST' }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/guest-list/${id}`, { method: 'DELETE' }),
};

// Widened (2026-12-29, Saket's ask) to match the Sales Calling queues'
// own outcome vocabulary — this used to be its own separate, narrower
// 3-value set (no_answer/declined/will_book). Cart.followUpOutcome is a
// plain String column on the backend, so this is purely a type change.
// 'declined' stays in the union for real pre-existing rows (16 live ones
// at the time of this change) — AbandonedCarts.tsx treats it as an alias
// for 'not_interested' everywhere it's displayed/bucketed, but it's not
// offered as a choice when logging a new call.
export type LiveFollowUpOutcome = 'no_answer' | 'calling_done' | 'interested' | 'not_interested' | 'will_book' | 'converted' | 'unreachable' | 'declined';
export interface LiveCart { id: string; guest: string; phone: string; eventId: string; eventTitle: string; city: string | null; amount: number; reminded: boolean; contacted: boolean; followUpAt: string | null; followUpOutcome: LiveFollowUpOutcome | null; followUpNote: string | null; followUpByEmail: string | null; followUpByName: string | null; nextFollowUpAt: string | null; createdAt: string; callLogs: LiveCallLog[]; }
export interface LiveCartStats { openCount: number; recoverable: number; recoveredCount: number; recoveredValue: number; recoveryRate: number; }
export const liveCarts = {
  list: (eventId?: string, past?: boolean) => {
    const params = new URLSearchParams();
    if (eventId) params.set('eventId', eventId);
    if (past) params.set('past', 'true');
    const qs = params.toString();
    return liveFetch<LiveCart[]>('/admin/carts' + (qs ? `?${qs}` : ''));
  },
  stats: () => liveFetch<LiveCartStats>('/admin/carts/stats'),
  remind: (id: string) => liveFetch<{ ok: true }>(`/admin/carts/${id}/remind`, { method: 'POST' }),
  bulkRemind: (ids: string[]) => liveFetch<{ ok: true; count: number }>('/admin/carts/bulk-remind', { body: { ids } }),
  remove: (id: string) => liveFetch<{ ok: true }>(`/admin/carts/${id}`, { method: 'DELETE' }),
  bulkRemove: (ids: string[]) => liveFetch<{ ok: true; count: number }>('/admin/carts/bulk-remove', { body: { ids } }),
  setFollowUp: (id: string, contacted: boolean, fields?: { at?: string; nextAt?: string | null; outcome?: LiveFollowUpOutcome | null; note?: string }) =>
    liveFetch<LiveCart>(`/admin/carts/${id}/contacted`, { method: 'PATCH', body: { contacted, ...fields } }),
};

// ---------- Sales-calling program (Sales Person/Sales Manager queues) ----------
// One shared outcome vocabulary for both sales-calling queues — see
// sales-calling.service.ts's own SALES_CALL_OUTCOMES comment.
export const SALES_CALL_OUTCOMES = ['no_answer', 'calling_done', 'interested', 'not_interested', 'will_book', 'converted', 'unreachable'] as const;
export interface LiveCallLog { id: string; staffId: string; staff: { id: string; name: string } | null; outcome: string; note: string | null; calledAt: string; }
export interface LiveSalesCart {
  id: string; userId: string; eventId: string; total: number; createdAt: string;
  user: { name: string; phone: string; city: string };
  event: { title: string; date: string; organizer: { brandName: string } | null };
  assignedTo: { id: string; name: string } | null;
  contactedAt: string | null; followUpOutcome: string | null; followUpNote: string | null; nextFollowUpAt: string | null; salesStatus: string;
  eventIsLive: boolean;
  isStale: boolean;
  pendingConversionConfirm: boolean;
  callLogs: LiveCallLog[];
}
export interface LiveSalesCustomer {
  id: string; userId: string; city: string | null; status: string; callAttempts: number;
  lastCallAt: string | null; nextFollowUpAt: string | null; note: string | null;
  user: { name: string; phone: string; city: string; gender: string; lastLoginAt: string | null; lastLoginPlatform: string | null };
  assignedTo: { id: string; name: string } | null;
  isStale: boolean;
  pendingConversionConfirm: boolean;
  callLogs: LiveCallLog[];
}
export interface LiveReassignmentLog {
  id: string; targetType: string; targetId: string; createdAt: string;
  fromStaffId: string | null; toStaffId: string; reassignedById: string;
  fromStaffName: string; toStaffName: string; reassignedByName: string;
}
export interface LiveSalesSettings {
  salesNoCityFallbackCity: string;
  salesIncentiveLowRate: number; salesIncentiveHighRate: number;
  salesIncentiveBracketLow: number; salesIncentiveBracketHigh: number;
}
export interface LiveSalesStaff {
  id: string; name: string; email: string; roleName: string; city: string | null; phone: string | null;
  salesCities: string[]; salesQueues: string[]; salesActive: boolean; callTarget: number | null; conversionTarget: number | null;
  incentiveMonthlyTarget: number;
}
export interface LiveSalesDashboardRow {
  id: string; name: string; email: string; salesCities: string[]; salesActive: boolean;
  callTarget: number | null; conversionTarget: number | null; incentiveMonthlyTarget: number;
  callsToday: number; conversionsThisWeek: number;
  assignedCarts: number; contactedCarts: number; convertedCarts: number;
  assignedCustomers: number; contactedCustomers: number; convertedCustomers: number;
  bookingsAttributed: number; revenueAttributed: number;
  bookingsThisMonth: number; incomeBeforeTarget: number; incomeAfterTarget: number; incentiveThisMonth: number;
}
export interface LiveIncentiveMonth {
  staffId: string; name?: string; month: string;
  qualifyingBookings: number; targetAtComputation: number; incomeBase: number; incentiveAmount: number;
  paidOut: boolean; paidUtr: string | null; paidAt: string | null;
}
export interface LiveIncentiveBooking {
  id: string; createdAt: string; total: number; commission: number; mainGuest: string; whatsapp: string;
  event: { title: string; commission: number | null };
  eligible: boolean; incentiveRate: number;
}
export interface LiveSalesBookingDetail {
  id: string; createdAt: string; mainGuest: string; whatsapp: string; qty: number; total: number; subtotal: number;
  commission: number; status: string; salesAttributedToId: string | null;
  event: { title: string; slug: string; date: string };
}
export const liveSalesCalling = {
  carts: () => liveFetch<LiveSalesCart[]>('/admin/sales-calling/carts'),
  bookingDetail: (id: string) => liveFetch<LiveSalesBookingDetail>(`/admin/sales-calling/booking/${encodeURIComponent(id)}`),
  logCartCall: (id: string, body: { outcome: string; note?: string; nextFollowUpAt?: string | null; force?: boolean }) =>
    liveFetch<{ ok: true }>(`/admin/sales-calling/carts/${id}/call`, { body }),
  reassignCart: (id: string, staffId: string) => liveFetch<{ ok: true }>(`/admin/sales-calling/carts/${id}/reassign`, { body: { staffId } }),
  customers: () => liveFetch<LiveSalesCustomer[]>('/admin/sales-calling/customers'),
  logCustomerCall: (id: string, body: { outcome: string; note?: string; nextFollowUpAt?: string | null; force?: boolean }) =>
    liveFetch<{ ok: true }>(`/admin/sales-calling/customers/${id}/call`, { body }),
  reassignCustomer: (id: string, staffId: string) => liveFetch<{ ok: true }>(`/admin/sales-calling/customers/${id}/reassign`, { body: { staffId } }),
  updateCustomerProfile: (id: string, patch: { city?: string; gender?: string; lastLoginPlatform?: 'app' | 'web' }) =>
    liveFetch<{ ok: true }>(`/admin/sales-calling/customers/${id}/profile`, { method: 'PATCH', body: patch }),
  staff: () => liveFetch<LiveSalesStaff[]>('/admin/sales-calling/staff'),
  updateStaff: (id: string, patch: { salesCities?: string[]; salesQueues?: string[]; salesActive?: boolean; callTarget?: number | null; conversionTarget?: number | null; incentiveMonthlyTarget?: number; phone?: string }) =>
    liveFetch<LiveSalesStaff>(`/admin/sales-calling/staff/${id}`, { method: 'PATCH', body: patch }),
  redistributeStaffBacklog: (id: string) => liveFetch<{ carts: number; customers: number }>(`/admin/sales-calling/staff/${id}/redistribute`, { body: {} }),
  redistributeMyBacklog: () => liveFetch<{ carts: number; customers: number }>('/admin/sales-calling/me/redistribute', { body: {} }),
  rebalanceCityQueue: (city: string, queueType: 'cart' | 'customer') =>
    liveFetch<{ moved: number; perStaff: Record<string, number> }>('/admin/sales-calling/rebalance', { body: { city, queueType } }),
  dashboard: (month?: string) => liveFetch<LiveSalesDashboardRow[]>(`/admin/sales-calling/dashboard${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  reassignmentLog: () => liveFetch<LiveReassignmentLog[]>('/admin/sales-calling/reassignment-log'),
  getSettings: () => liveFetch<LiveSalesSettings>('/admin/sales-calling/settings'),
  updateSettings: (patch: Partial<LiveSalesSettings>) => liveFetch<LiveSalesSettings>('/admin/sales-calling/settings', { method: 'PATCH', body: patch }),
};
export const liveSalesIncentive = {
  register: () => liveFetch<{ paid: LiveIncentiveMonth[]; currentMonth: LiveIncentiveMonth[] }>('/admin/sales-incentive/register'),
  markPaid: (staffId: string, month: string, utr: string) =>
    liveFetch<LiveIncentiveMonth>(`/admin/sales-incentive/${staffId}/pay`, { body: { month, utr } }),
  bookings: (staffId: string, month: string) =>
    liveFetch<LiveIncentiveBooking[]>(`/admin/sales-incentive/${staffId}/bookings?month=${encodeURIComponent(month)}`),
  myProgress: () => liveFetch<LiveIncentiveMonth>('/admin/sales-incentive/me'),
};

export interface LiveMonitor {
  total: number;
  checkedIn: number;
  remaining: number;
  pct: number;
  rejected: number;
  scanRate: number;
  histogram: number[];
  feed: { ok: boolean; text: string; at: string }[];
  salesPaused: boolean;
}
export interface LiveMonitorOverviewRow {
  id: string; title: string; date: string; durationHrs: number;
  city: string | null; venueName: string | null; salesPaused: boolean; isRunning: boolean;
  total: number; checkedIn: number; pct: number; rejected: number;
}
export const liveLiveMonitor = {
  get: (eventId: string) => liveFetch<LiveMonitor>(`/admin/events/${eventId}/live`),
  checkIn: (eventId: string, name: string, count?: number) => liveFetch<unknown>(`/admin/events/${eventId}/live/check-in`, { body: { name, count } }),
  overview: () => liveFetch<LiveMonitorOverviewRow[]>('/admin/live-monitor'),
};

export const liveManualBooking = {
  create: (body: {
    eventId: string; lines: { tierId: string; qty: number }[]; guestName: string; phone: string; gender?: string;
    others?: { name: string; gender?: string; whatsapp?: string }[]; method: string;
  }) => liveFetch<LiveBooking>('/admin/bookings', { body }),
};

export interface LiveNotification {
  id: string;
  icon: string;
  text: string;
  to: string | null;
  read: boolean;
  createdAt: string;
}
export const liveNotifications = {
  list: () => liveFetch<LiveNotification[]>('/admin/notifications'),
  markRead: (id: string) => liveFetch<LiveNotification>(`/admin/notifications/${id}/read`, { method: 'POST' }),
  markAllRead: () => liveFetch<{ ok: true }>('/admin/notifications/mark-all-read', { method: 'POST' }),
};

export { LiveApiError };
