import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import type { Prisma } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma.service';
import { WhatsappService } from '../notifications/whatsapp';
import { EmailService } from '../notifications/email';
import { money } from '../notifications/email-templates';
import { NotificationsService } from '../admin/notifications.service';
import { OrgNotificationsService } from '../notifications/org-notifications';
import { GuestNotificationsService } from '../notifications/guest-notifications';
import { GuestListService } from '../admin/guestlist.service';
import { LiveMonitorService } from '../admin/live-monitor.service';
import { CatalogService } from '../catalog/catalog.service';
import { notifyEventOwner } from '../common/notify-event-owner';
import { OrgAccessService } from './org-access.service';
import { toCitySlug } from '../common/city-slug';
import { BookingsService } from '../bookings/bookings.service';
import { PushService } from '../notifications/push';

const HOLD_TTL_MS = 8 * 60 * 1000; // matches HoldsService — a cart still `active` past this is abandoned

// Applied on approval when nothing's set yet — 2026-10-02, matches the
// rate already in effect for most real events (54/65 were already at 10%
// by hand before this went in). A negotiated rate set for a specific
// organizer always wins; see adminApprove's own comment.
const DEFAULT_COMMISSION_PCT = 10;

interface TierInput {
  id?: string;
  name: string;
  price: number;
  quantity: number;
  includes?: string[];
  description?: string;
  coverCharge?: number;
  coverChargeNote?: string;
  freeCutoff?: string;
  lateFeePrice?: number;
}

export interface EventInput {
  id?: string;
  title: string;
  slug?: string;
  description?: string;
  category?: string;
  subCategory?: string;
  ageLimit?: string;
  tags?: string[];
  date?: string;
  durationHrs?: number;
  // Optional — for a multi-day series (a workshop running daily over N
  // days), `date` stays the first session's start but the event only
  // counts as "over" once seriesEndDate passes — see Event.seriesEndDate's
  // own doc comment in schema.prisma. Omitting on an edit leaves the
  // event's existing value untouched; explicit null clears it back to a
  // normal single-day event.
  seriesEndDate?: string | null;
  // Exactly one of venueId or privateCity+privateLocality should be sent —
  // whichever is present (checked via `!== undefined`, so the other mode's
  // fields must be entirely omitted, not sent as ''/null) decides the mode.
  // Omitting both on an edit leaves the event's existing mode untouched.
  venueId?: string;
  privateCity?: string;
  privateLocality?: string;
  // Only meaningful for a private-address event (privateCity/privateLocality
  // set) — the real address + Google Maps link, kept hidden from public
  // listings and only sent to confirmed guests via WhatsApp ~3h before the
  // event (see EventLocationService). Omitting on an edit leaves the
  // event's existing value untouched, same convention as the rest of this
  // input; explicit null/'' clears it.
  exactAddress?: string | null;
  mapLink?: string | null;
  // Third venue mode — a real, public venue not yet on Prebooze. Sending
  // unlistedVenueName is what selects this mode (checked the same
  // `!== undefined` way as venueId/privateCity above); unlistedVenueAddress
  // and the Instagram link are optional within it. See Event.
  // unlistedVenueName's own schema comment for the full reasoning.
  unlistedVenueName?: string;
  unlistedVenueCity?: string;
  unlistedVenueAddress?: string;
  unlistedVenueInstagramUrl?: string;
  status?: 'draft' | 'pending' | 'approved' | 'rejected';
  conditions?: string[];
  rules?: unknown;
  lineup?: unknown;
  posterHue?: number;
  seo?: unknown;
  promoterConfig?: unknown;
  galleryUrls?: string[];
  teaserVideoUrl?: string | null;
  socialBanners?: unknown;
  posterUrl?: string | null;
  isHypePage?: boolean;
  heroVideoUrl?: string | null;
  heroImageUrl?: string | null;
  layoutImageUrl?: string | null;
  faqs?: { q: string; a: string }[];
  featureBullets?: string[];
  // Deliberate per-event exception to the platform-wide refund policy — see
  // Event.nonRefundable's own schema comment. Omitting on an edit leaves
  // the event's existing value untouched, same convention as the rest of
  // this input.
  nonRefundable?: boolean;
  tiers?: TierInput[];
  // Real, registered co-organizers on this event — Organizer.id strings
  // only, resolved via search-and-select in the wizard, never free text.
  // Validated against the real Organizer table in saveEvent() below; an
  // id that doesn't resolve to a real row is rejected outright, which is
  // what actually enforces "both orgs must be registered" (there's no
  // fallback to a name-only credit). Omitting this on an edit leaves the
  // existing list untouched, same convention as tags/conditions.
  collaboratorOrganizerIds?: string[];
  // Display-only co-host credits — {name, instagramUrl?}[], never validated
  // against any real table (that's the whole point). See Event.
  // freeTextCollaborators's own schema comment for why this is a separate
  // field from collaboratorOrganizerIds rather than a mixed-type array.
  freeTextCollaborators?: { name: string; instagramUrl?: string }[];
}

function slugifyBase(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'event';
}

@Injectable()
export class OrganizerService {
  private readonly log = new Logger('Organizer');

  constructor(
    private prisma: PrismaService,
    private wa: WhatsappService,
    private email: EmailService,
    private notifications: NotificationsService,
    private orgNotifications: OrgNotificationsService,
    private guestListSvc: GuestListService,
    private liveMonitorSvc: LiveMonitorService,
    private orgAccess: OrgAccessService,
    private jwt: JwtService,
    private bookingsSvc: BookingsService,
    private push: PushService,
    private guestNotifications: GuestNotificationsService,
  ) {}

  /** Any team member (any role) can call this for basic org display context
   * (brand/logo/city — several dashboard pages need it just to show "who am
   * I working for"). PAN/GSTIN/bank details no longer live on this row at
   * all (see PaymentProfile) — they're fetched separately via
   * listPaymentProfiles, gated on "Payouts & withdrawals" there. */
  async me(userId: string) {
    return (await this.orgAccess.resolve(userId)).org;
  }

  /** Every gate-ops endpoint below (guest list, live monitor, manual
   * check-in, promoter guests) needs the same "is this my event" check
   * before touching it — factored out once rather than repeated five times. */
  private async myEvent(userId: string, eventId: string) {
    const org = await this.myOrganizer(userId);
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event || !this.canAccessEvent(event, org.id)) throw new ForbiddenException("Not your event");
    return event;
  }

  // ---------- gate ops: guest list (reuses AdminGuestListService — same
  // GuestListEntry model, just organizer-owned instead of staff-operated) ----------
  async guestList(userId: string, eventId: string) {
    await this.orgAccess.require(userId, 'Guest list', 'view');
    await this.myEvent(userId, eventId);
    return this.guestListSvc.list(eventId);
  }

  async addGuestListEntry(userId: string, eventId: string, body: Parameters<GuestListService['add']>[2]) {
    const org = await this.orgAccess.require(userId, 'Guest list', 'edit');
    await this.myEvent(userId, eventId);
    return this.guestListSvc.add(eventId, org.brandName, body);
  }

  async toggleGuestArrived(userId: string, entryId: string) {
    await this.orgAccess.require(userId, 'Guest list', 'edit');
    const entry = await this.prisma.guestListEntry.findUnique({ where: { id: entryId } });
    if (!entry) throw new NotFoundException('Guest list entry not found');
    await this.myEvent(userId, entry.eventId);
    return this.guestListSvc.toggleArrived(entryId);
  }

  async removeGuestListEntry(userId: string, entryId: string) {
    await this.orgAccess.require(userId, 'Guest list', 'edit');
    const entry = await this.prisma.guestListEntry.findUnique({ where: { id: entryId } });
    if (!entry) throw new NotFoundException('Guest list entry not found');
    await this.myEvent(userId, entry.eventId);
    return this.guestListSvc.remove(entryId);
  }

  /** All promoter-brought guests for this event, across every promoter —
   * unlike PromoterService.guests() (scoped to one promoter's own slug),
   * the organizer needs the full door list for their own event. */
  async promoterGuests(userId: string, eventId: string) {
    await this.orgAccess.require(userId, 'Guest list', 'view');
    await this.myEvent(userId, eventId);
    const rows = await this.prisma.promoterGuest.findMany({ where: { eventId }, orderBy: { createdAt: 'desc' } });
    // promoterSlug is the URL-style slug (e.g. "dj-ritik-promo"), not
    // necessarily readable — resolve the real brand name for the scanner
    // to show, same as attendees() does for a paid booking's promoterRef.
    const slugs = [...new Set(rows.map((r) => r.promoterSlug))];
    const names = slugs.length
      ? new Map((await this.prisma.promoter.findMany({ where: { slug: { in: slugs } }, select: { slug: true, name: true } })).map((p) => [p.slug, p.name]))
      : new Map<string, string>();
    return rows.map((r) => ({ ...r, promoterName: names.get(r.promoterSlug) }));
  }

  // ---------- gate ops: live monitor (reuses AdminLiveMonitorService) ----------
  async live(userId: string, eventId: string) {
    await this.orgAccess.require(userId, 'Attendees & check-in', 'view');
    await this.myEvent(userId, eventId);
    return this.liveMonitorSvc.live(eventId);
  }

  async manualCheckIn(userId: string, eventId: string, name: string, count?: number) {
    await this.orgAccess.require(userId, 'Attendees & check-in', 'edit');
    await this.myEvent(userId, eventId);
    return this.liveMonitorSvc.manualCheckIn(eventId, name, count);
  }

  /** Live Monitor only (not the camera/QR scanner — see
   * LiveMonitorService.revertCheckIn's own comment) — allowed any time the
   * event hasn't fully ended yet, same "still live" bar the rest of this
   * gate-ops section already gates on via the events()/live() event picker. */
  async revertCheckIn(userId: string, eventId: string, bookingId: string) {
    await this.orgAccess.require(userId, 'Attendees & check-in', 'edit');
    const event = await this.myEvent(userId, eventId);
    if (CatalogService.isEventOver(event)) throw new BadRequestException("This event has ended — check-ins can't be reverted anymore");
    return this.liveMonitorSvc.revertCheckIn(eventId, bookingId);
  }

  /** Organizer-owned counterpart to AdminEventsController's pause-sales
   * (staff can already do this for any event; this lets the organizer do it
   * for their own without needing to call support). Same Event.salesPaused
   * field, enforced in the same place (priceHold()). */
  async setSalesPaused(userId: string, eventId: string, paused: boolean) {
    await this.orgAccess.require(userId, 'Events & wizard', 'edit');
    await this.myEvent(userId, eventId);
    return this.prisma.event.update({ where: { id: eventId }, data: { salesPaused: paused } });
  }

  /** Self-serve profile edit — the counterpart to VenueService.updateListing.
   * Covers every field the onboarding form itself captures, so there's no
   * "changes go through support" gap for organizers — unlike Venue (whose
   * city stays admin-gated for directory integrity), an organizer's own
   * brand/username/city are theirs to correct or rebrand. Username changes
   * are checked for collision the same way KycService.newOrganizerRow picks
   * one at creation time, just rejecting instead of auto-suffixing since
   * this is a deliberate rename, not a first-pick. brandName/logoUrl are
   * also mirrored onto User.orgBrand/orgLogoUrl — those are read straight
   * off the JWT-fetched user for the global header, so a rename here used
   * to go stale there until this synced it back. */
  async updateMe(userId: string, patch: { brandName?: string; username?: string; city?: string; country?: string; state?: string; pincode?: string; logoUrl?: string; about?: string; socialLinks?: { instagram?: string; facebook?: string; other?: string[] }; contact?: string; contactPerson?: string; phone?: string; eventTypes?: string }) {
    const org = await this.orgAccess.require(userId, 'Settings', 'edit');

    const username = patch.username?.trim().toLowerCase();
    if (username && username !== org.username) {
      if (!/^[a-z0-9-]{3,30}$/.test(username)) throw new BadRequestException('Username must be 3-30 characters — letters, numbers and hyphens only');
      const taken = await this.prisma.organizer.findUnique({ where: { username } });
      if (taken) throw new BadRequestException('That username is already taken');
    }

    const updated = await this.prisma.organizer.update({
      where: { id: org.id },
      data: {
        brandName: patch.brandName?.trim(),
        username,
        city: patch.city?.trim(),
        country: patch.country?.trim(),
        state: patch.state?.trim(),
        pincode: patch.pincode?.trim(),
        logoUrl: patch.logoUrl,
        about: patch.about?.trim(),
        socialLinks: patch.socialLinks as Prisma.InputJsonValue,
        contact: patch.contact?.trim(),
        contactPerson: patch.contactPerson?.trim(),
        phone: patch.phone?.trim(),
        eventTypes: patch.eventTypes,
      },
    });

    if (org.userId && (patch.brandName !== undefined || patch.logoUrl !== undefined || username)) {
      await this.prisma.user.update({
        where: { id: org.userId },
        data: {
          orgBrand: patch.brandName !== undefined ? updated.brandName : undefined,
          orgLogoUrl: patch.logoUrl !== undefined ? updated.logoUrl : undefined,
          orgUsername: username ? updated.username : undefined,
        },
      });
    }

    return updated;
  }


  /** Resolves the org row for the real owner OR an invited team member —
   * plain resolution only, no permission check (callers that need one call
   * orgAccess.require directly; this is for internal ownership lookups like
   * myEvent, and for spots where any team member should pass regardless of
   * role, same as before team members existed at all). */
  private async myOrganizer(userId: string) {
    return (await this.orgAccess.resolve(userId)).org;
  }

  /** A tagged collaborator (Event.collaboratorOrganizerIds) gets full
   * access to THIS event — same as the real owner — everywhere this is
   * used: the events list, gate ops (guest list/live monitor/check-in/
   * promoter guests via myEvent), attendees, bookings, abandoned carts.
   * Deliberately never widens account-wide surfaces (payouts/ledger
   * balance, coupons, payment profiles) — a collaborator sees this
   * event's own numbers (tiers.sold, Event.commission, this event's
   * bookings/attendees), never the creator's other events or their
   * withdrawable balance. */
  private canAccessEvent(event: { organizerId: string | null; collaboratorOrganizerIds: string[] }, orgId: string): boolean {
    return event.organizerId === orgId || event.collaboratorOrganizerIds.includes(orgId);
  }

  /** Real delete (not a status change) — for an event with a genuine
   * mistake behind it (wrong details, duplicate, organizer changed their
   * mind) rather than one that just needs rejecting. Deliberately blocked
   * the instant a single real Booking exists: Booking has a real FK to
   * Event with no cascade (same as every other FK here), so a raw delete
   * would fail at the Postgres level anyway once a guest has actually
   * paid — this just gives a clear reason instead of a raw constraint
   * error. Everything else with a real (non-cascading) FK to Event but no
   * completed-money meaning of its own — TicketTier, WaitlistEntry, Cart,
   * GuestListEntry, CheckInLog, PromoterGuest, PromoterEventSettlement,
   * PromoterTeamSettlement — is cleaned up in the same transaction.
   * Denormalized eventId columns with no FK at all (OrgReview,
   * OrganizerLedgerTx, VenueLedgerTx, MarketingOrder, LedgerEntry,
   * FunnelEvent) are deliberately left alone — those are designed to
   * outlive the event they reference (see OrgReview.eventTitle's own
   * denormalization comment), and none of them can exist without a real
   * Booking or a real marketing spend having happened first, both
   * extremely unlikely for the "I made this by mistake" case this exists
   * for. EventInterest/EventWishlist (bare interest/save flags, no FK)
   * are deleted too, purely for tidiness. */
  private async assertEventDeletable(eventId: string) {
    const bookingCount = await this.prisma.booking.count({ where: { eventId } });
    if (bookingCount > 0) {
      throw new BadRequestException(`This event has ${bookingCount} real booking${bookingCount > 1 ? 's' : ''} — it can't be deleted. Contact Prebooze support if it genuinely needs to be cancelled.`);
    }
  }

  private async deleteEventCascade(eventId: string) {
    await this.prisma.$transaction([
      this.prisma.ticketTier.deleteMany({ where: { eventId } }),
      this.prisma.waitlistEntry.deleteMany({ where: { eventId } }),
      this.prisma.cart.deleteMany({ where: { eventId } }),
      this.prisma.guestListEntry.deleteMany({ where: { eventId } }),
      this.prisma.checkInLog.deleteMany({ where: { eventId } }),
      this.prisma.promoterGuest.deleteMany({ where: { eventId } }),
      this.prisma.promoterEventSettlement.deleteMany({ where: { eventId } }),
      this.prisma.promoterTeamSettlement.deleteMany({ where: { eventId } }),
      this.prisma.eventInterest.deleteMany({ where: { eventId } }),
      this.prisma.eventWishlist.deleteMany({ where: { eventId } }),
      this.prisma.event.delete({ where: { id: eventId } }),
    ]);
  }

  /** Organizer-triggered manual re-send of the private-address location
   * WhatsApp — e.g. fixing a typo in the address, or a "just in case"
   * reminder closer to doors. Deliberately not gated by Event.locationSentAt
   * (BookingsService.sendEventLocation's own doc comment covers why). */
  async resendEventLocation(userId: string, eventId: string) {
    const org = await this.orgAccess.require(userId, 'Events & wizard', 'edit');
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    if (!this.canAccessEvent(event, org.id)) throw new ForbiddenException();
    return this.bookingsSvc.sendEventLocation(eventId);
  }

  /** Organizer self-serve delete — only their own event (owner or a tagged
   * collaborator, same canAccessEvent every other event-scoped write
   * already uses), and only when assertEventDeletable allows it. */
  async deleteEvent(userId: string, eventId: string) {
    const org = await this.orgAccess.require(userId, 'Events & wizard', 'edit');
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    if (!this.canAccessEvent(event, org.id)) throw new ForbiddenException();
    await this.assertEventDeletable(eventId);
    await this.deleteEventCascade(eventId);
    return { ok: true };
  }

  /** Admin god-mode delete — any organizer's event, no ownership check
   * (same "admin god mode" reasoning as adminUpsertEvent above), still
   * subject to the same real-bookings safety check as the organizer's own
   * delete — admin isn't a way to destroy real guest tickets/money either,
   * just a way to remove a problem event before anyone's actually paid
   * for it (spam, policy violation, duplicate, wrong organizer, etc). */
  async adminDeleteEvent(eventId: string) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    await this.assertEventDeletable(eventId);
    await this.deleteEventCascade(eventId);
    return { ok: true };
  }

  private async uniqueSlug(base: string) {
    let candidate = base;
    let n = 1;
    while (await this.prisma.event.findUnique({ where: { slug: candidate } })) {
      candidate = `${base}-${++n}`;
    }
    return candidate;
  }

  // ---------- events ----------
  async events(userId: string) {
    const org = await this.orgAccess.require(userId, 'Events & wizard', 'view');
    // Includes events this organizer is a tagged collaborator on, not just
    // their own — same full access as the owner (see canAccessEvent).
    return this.prisma.event.findMany({
      where: { OR: [{ organizerId: org.id }, { collaboratorOrganizerIds: { has: org.id } }] },
      include: { tiers: true, venue: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Create or edit. Status is client-controllable only between draft/pending
   * — approved/rejected are review outcomes and can only ever be set by
   * POST /admin/events/:id/{approve,reject}, never directly here (organizer
   * or admin path alike). Shared by both OrganizerController's self-serve
   * upsertEvent and AdminEventsController's admin "god mode" create/edit
   * (see adminUpsertEvent below) — same merge-not-replace semantics either
   * way, just a different source of truth for organizerId/ownership. */
  private async saveEvent(organizerId: string | null, organizerBrandName: string, input: EventInput) {
    if (!input.title?.trim()) throw new BadRequestException('title is required');

    let eventId = input.id;
    let slug: string | undefined;
    let existing: Awaited<ReturnType<typeof this.prisma.event.findUnique>> = null;
    if (eventId) {
      existing = await this.prisma.event.findUnique({ where: { id: eventId } });
      if (!existing) throw new NotFoundException('Event not found');
      slug = existing.slug; // stable once created, even if the title changes
    } else {
      eventId = 'ev-' + randomBytes(6).toString('hex');
      slug = await this.uniqueSlug(slugifyBase(input.title));
    }

    // New events default to pending (or draft, if explicitly requested) —
    // unchanged. An edit to an EXISTING event must not silently reset its
    // status: this used to force status='pending' on every save regardless
    // of what the event's status already was — a routine title/poster edit
    // to a live, approved event silently un-published it, since no caller
    // actually re-sends status:'approved' on an ordinary edit (confirmed
    // the hard way: Toxic Bolly Night dropped offline ~20 min after being
    // approved, from an otherwise unrelated edit). Now an edit preserves
    // the existing status unless the caller explicitly sends a different
    // one — an intentional "resubmit for approval" or admin approve/reject
    // action still works exactly as before, since those do send status.
    const status = existing ? (input.status !== undefined ? input.status : existing.status) : input.status === 'draft' ? 'draft' : 'pending';

    // Mode is decided by which the client actually sent, not by truthiness —
    // omitting all relevant keys entirely (e.g. a status-only resubmit)
    // leaves whichever mode the event already had. Three mutually exclusive
    // modes now: a real registered Venue, a private/hidden address, or a
    // real public venue name that isn't a Prebooze partner yet (see Event.
    // unlistedVenueName's own schema comment).
    let venueId: string | null;
    let privateCity: string | null;
    let privateLocality: string | null;
    let unlistedVenueName: string | null;
    let unlistedVenueCity: string | null;
    let unlistedVenueAddress: string | null;
    let unlistedVenueInstagramUrl: string | null;
    if (input.venueId !== undefined) {
      const venue = input.venueId ? await this.prisma.venue.findUnique({ where: { id: input.venueId } }) : null;
      if (!venue) throw new BadRequestException('Unknown venue');
      venueId = venue.id;
      privateCity = null;
      privateLocality = null;
      unlistedVenueName = null;
      unlistedVenueCity = null;
      unlistedVenueAddress = null;
      unlistedVenueInstagramUrl = null;
    } else if (input.privateCity !== undefined || input.privateLocality !== undefined) {
      privateCity = input.privateCity?.trim() || null;
      privateLocality = input.privateLocality?.trim() || null;
      if (!privateCity || !privateLocality) throw new BadRequestException('Both city and locality are required for a private-address event');
      venueId = null;
      unlistedVenueName = null;
      unlistedVenueCity = null;
      unlistedVenueAddress = null;
      unlistedVenueInstagramUrl = null;
    } else if (input.unlistedVenueName !== undefined) {
      unlistedVenueName = input.unlistedVenueName?.trim() || null;
      if (!unlistedVenueName) throw new BadRequestException('A venue name is required');
      unlistedVenueCity = input.unlistedVenueCity?.trim() || null;
      unlistedVenueAddress = input.unlistedVenueAddress?.trim() || null;
      unlistedVenueInstagramUrl = input.unlistedVenueInstagramUrl?.trim() || null;
      venueId = null;
      privateCity = null;
      privateLocality = null;
    } else if (existing) {
      venueId = existing.venueId;
      privateCity = existing.privateCity;
      privateLocality = existing.privateLocality;
      unlistedVenueName = existing.unlistedVenueName;
      unlistedVenueCity = existing.unlistedVenueCity;
      unlistedVenueAddress = existing.unlistedVenueAddress;
      unlistedVenueInstagramUrl = existing.unlistedVenueInstagramUrl;
    } else {
      throw new BadRequestException('Pick a venue, set both a city and locality for a private-address event, or name a venue not yet on Prebooze');
    }

    // Only meaningful in private-address mode — a switch to a real venue
    // clears any exact address/map link that was set for the old mode
    // (a venue already has its own real address). Within private mode,
    // omitting the field on an edit leaves it untouched like everything else.
    const isPrivateAddressMode = !!privateCity && !!privateLocality;
    const exactAddress = isPrivateAddressMode ? (input.exactAddress !== undefined ? input.exactAddress?.trim() || null : existing?.exactAddress ?? null) : null;
    const mapLink = isPrivateAddressMode ? (input.mapLink !== undefined ? input.mapLink?.trim() || null : existing?.mapLink ?? null) : null;

    // Real, registered co-organizers only — this is the actual enforcement
    // point for "both orgs must be registered." Every id must resolve to a
    // real Organizer row, or the whole save is rejected (no silent drop,
    // no fallback to a name-only credit). Deduped and never includes the
    // event's own organizerId. Omitting the field on an edit leaves the
    // existing list untouched, same merge convention as everything else
    // here.
    let collaboratorOrganizerIds: string[];
    if (input.collaboratorOrganizerIds !== undefined) {
      const ids = [...new Set(input.collaboratorOrganizerIds.filter((id) => id && id !== organizerId))];
      if (ids.length) {
        const found = await this.prisma.organizer.findMany({ where: { id: { in: ids } }, select: { id: true } });
        if (found.length !== ids.length) {
          const missing = ids.filter((id) => !found.some((f) => f.id === id));
          throw new BadRequestException(`Unknown organizer(s): ${missing.join(', ')}`);
        }
      }
      collaboratorOrganizerIds = ids;
    } else {
      collaboratorOrganizerIds = existing?.collaboratorOrganizerIds ?? [];
    }

    // Display-only — never validated against any table, that's the point.
    // Just trimmed/filtered so a blank name can't sneak in.
    const freeTextCollaborators = input.freeTextCollaborators !== undefined
      ? input.freeTextCollaborators.filter((c) => c.name?.trim()).map((c) => ({ name: c.name.trim(), instagramUrl: c.instagramUrl?.trim() || undefined }))
      : ((existing?.freeTextCollaborators as { name: string; instagramUrl?: string }[] | undefined) ?? []);

    // An edit is a merge onto the existing row, not a wholesale replace —
    // fields the client didn't send (e.g. a quick "approve my draft" resend
    // that only touches status) must not wipe out what's already saved.
    const data = {
      title: input.title.trim(),
      description: input.description ?? existing?.description ?? '',
      category: input.category ?? existing?.category ?? '',
      subCategory: input.subCategory ?? existing?.subCategory,
      ageLimit: input.ageLimit ?? existing?.ageLimit ?? '',
      tags: input.tags ?? existing?.tags ?? [],
      date: input.date ? new Date(input.date) : (existing?.date ?? new Date()),
      durationHrs: input.durationHrs ?? existing?.durationHrs ?? 0,
      seriesEndDate: input.seriesEndDate !== undefined ? (input.seriesEndDate ? new Date(input.seriesEndDate) : null) : (existing?.seriesEndDate ?? null),
      venueId,
      privateCity,
      privateLocality,
      unlistedVenueName,
      unlistedVenueCity,
      unlistedVenueAddress,
      unlistedVenueInstagramUrl,
      exactAddress,
      mapLink,
      organizerId,
      collaboratorOrganizerIds,
      freeTextCollaborators: freeTextCollaborators as Prisma.InputJsonValue,
      status: status as never,
      conditions: input.conditions ?? existing?.conditions ?? [],
      rules: (input.rules ?? existing?.rules ?? []) as Prisma.InputJsonValue,
      lineup: (input.lineup ?? existing?.lineup ?? []) as Prisma.InputJsonValue,
      posterHue: input.posterHue ?? existing?.posterHue ?? (input.title.length * 47) % 360,
      seo: (input.seo ?? existing?.seo) as Prisma.InputJsonValue,
      promoterConfig: (input.promoterConfig ?? existing?.promoterConfig) as Prisma.InputJsonValue,
      galleryUrls: input.galleryUrls ?? existing?.galleryUrls ?? [],
      teaserVideoUrl: input.teaserVideoUrl !== undefined ? input.teaserVideoUrl : (existing?.teaserVideoUrl ?? null),
      socialBanners: (input.socialBanners ?? existing?.socialBanners) as Prisma.InputJsonValue,
      posterUrl: input.posterUrl !== undefined ? input.posterUrl : (existing?.posterUrl ?? null),
      nonRefundable: input.nonRefundable ?? existing?.nonRefundable ?? false,
      isHypePage: input.isHypePage ?? existing?.isHypePage ?? false,
      heroVideoUrl: input.heroVideoUrl !== undefined ? input.heroVideoUrl : (existing?.heroVideoUrl ?? null),
      heroImageUrl: input.heroImageUrl !== undefined ? input.heroImageUrl : (existing?.heroImageUrl ?? null),
      layoutImageUrl: input.layoutImageUrl !== undefined ? input.layoutImageUrl : (existing?.layoutImageUrl ?? null),
      faqs: (input.faqs ?? existing?.faqs) as Prisma.InputJsonValue,
      featureBullets: input.featureBullets ?? existing?.featureBullets ?? [],
    };

    await this.prisma.event.upsert({
      where: { id: eventId },
      create: { id: eventId, slug: slug!, ...data },
      update: data,
    });

    // only on the transition INTO pending — an edit re-saved while already
    // pending shouldn't re-notify on every keystroke-driven autosave
    if (status === 'pending' && existing?.status !== 'pending') {
      await this.notifications.notify('⚠', `"${data.title}" submitted for approval by ${organizerBrandName}`, '/admin/events?status=pending');
    }

    // same merge rule as above: omitting `tiers` entirely (e.g. a status-only
    // resubmit) must leave existing tiers alone, not wipe them
    if (input.tiers) await this.syncTiers(eventId, input.tiers);
    else if (!existing) throw new BadRequestException('At least one ticket tier is required');

    return this.prisma.event.findUniqueOrThrow({ where: { id: eventId }, include: { tiers: true, venue: true } });
  }

  /** Real, registered organizers this organizer can tag as a co-organizer —
   * any real Organizer row, not gated on `verified` (the venue side's own
   * collaboratorOptions() restricts to verified organizers for a lighter,
   * read-only credit with "no consent needed"; the bar decided for this
   * full-access feature was "registered", not "verified" — deliberately
   * not the stricter check). Excludes the caller's own organizer — never
   * useful to collaborate with yourself, and saveEvent() strips it anyway
   * if it slipped through. */
  async collaboratorOptions(userId: string) {
    const org = await this.myOrganizer(userId);
    return this.prisma.organizer.findMany({
      where: { id: { not: org.id } },
      select: { id: true, brandName: true, username: true, city: true },
      orderBy: { brandName: 'asc' },
    });
  }

  async upsertEvent(userId: string, input: EventInput) {
    const org = await this.orgAccess.require(userId, 'Events & wizard', 'edit');
    if (!input.id) return this.saveEvent(org.id, org.brandName, input);

    const existing = await this.prisma.event.findUnique({ where: { id: input.id } });
    if (!existing) throw new NotFoundException('Event not found');
    if (!this.canAccessEvent(existing, org.id)) throw new ForbiddenException();
    if (existing.organizerId === org.id) return this.saveEvent(org.id, org.brandName, input);

    // A collaborator editing this event must never reassign ownership to
    // themselves via this path — saveEvent's first param sets
    // Event.organizerId unconditionally on save, so the TRUE owner's id
    // (not the caller's) is what gets passed through here.
    const owner = existing.organizerId ? await this.prisma.organizer.findUnique({ where: { id: existing.organizerId } }) : null;
    return this.saveEvent(existing.organizerId, owner?.brandName ?? 'the organizer', input);
  }

  /** Admin "god mode" create/edit — closes the gap left by slice 3's
   * directory CRUD (organizers/promoters/lineups/venues), which didn't
   * cover events: only the approve/reject queue + narrow field patches
   * (commission/paid-out/pause-sales/poster) existed before this. Unlike
   * the organizer path, there's no ownership check — admin can create or
   * edit any organizer's event directly, same "god mode" reasoning as the
   * rest of the directory CRUD slice.
   *
   * organizerId is only optional when editing an event that's already
   * legitimately venue-hosted (Event.hostedByVenue, no organizer by
   * design — see VenueHostedEvents) — admin can still touch its title,
   * copy, tickets etc. without being forced to misrepresent it as
   * organizer-run by picking one. Creating a new event, or editing any
   * organizer-run one, still requires a real organizerId. */
  async adminUpsertEvent(input: EventInput & { organizerId?: string }) {
    if (input.organizerId) {
      const org = await this.prisma.organizer.findUnique({ where: { id: input.organizerId } });
      if (!org) throw new BadRequestException('Unknown organizer');
      return this.saveEvent(org.id, org.brandName, input);
    }
    const existing = input.id ? await this.prisma.event.findUnique({ where: { id: input.id }, select: { hostedByVenue: true } }) : null;
    if (!existing?.hostedByVenue) throw new BadRequestException('organizerId is required');
    return this.saveEvent(null, 'the venue', input);
  }

  /** All validation runs first, against the full incoming `tiers` array,
   * before a single write is queued — then every create/update/delete
   * lands as one `$transaction`. Previously this validated and deleted
   * tier-by-tier inline: a later tier failing validation (e.g. cover
   * charge exceeding price) still left earlier deletes/writes in this
   * same call already committed, since none of it was atomic — a rejected
   * request could silently wipe out real, unrelated tiers. */
  private async syncTiers(eventId: string, tiers: TierInput[]) {
    const existing = await this.prisma.ticketTier.findMany({ where: { eventId } });
    const keepIds = new Set(tiers.filter((t) => t.id).map((t) => t.id));

    const toRemove = existing.filter((t) => !keepIds.has(t.id));
    for (const t of toRemove) {
      if (t.sold > 0) throw new BadRequestException(`Can't remove "${t.name}" — it already has ${t.sold} sold`);
    }

    const ops: Prisma.PrismaPromise<unknown>[] = [];
    for (const t of tiers) {
      if (!t.name?.trim()) throw new BadRequestException('Every ticket tier needs a name');
      const price = Math.max(0, Math.round(t.price));
      const coverCharge = Math.max(0, Math.round(t.coverCharge ?? 0));
      // Time-limited free entry only makes sense on a ₹0 tier, and a
      // cutoff with no fallback price would leave the post-window price
      // undefined — both silently dropped rather than erroring, matching
      // how the create/edit forms already clear them client-side too.
      const freeCutoff = price === 0 ? t.freeCutoff : undefined;
      const lateFeePrice = freeCutoff && t.lateFeePrice && t.lateFeePrice > 0 ? Math.round(t.lateFeePrice) : undefined;
      // A ₹0 tier with a late fee genuinely charges lateFeePrice once the
      // window closes (see ticket-tier-pricing.ts's effectiveTierPrice) —
      // cover charge can redeem up to whatever a guest actually pays, so it
      // needs to check against that, not the always-₹0 base price. Bookings
      // service only ever applies the cover charge to bookings made in that
      // closed/late-fee window (see create()/manualBooking() below) — a
      // genuinely free booking never gets a redeemable credit it didn't pay for.
      if (coverCharge > (lateFeePrice ?? price)) throw new BadRequestException(`"${t.name}"'s cover charge can't exceed its ticket price`);
      const common = {
        name: t.name.trim(),
        price,
        quantity: Math.max(0, Math.round(t.quantity)),
        includes: t.includes ?? [],
        description: t.description,
        coverCharge,
        coverChargeNote: t.coverChargeNote,
        // null, not undefined — this is an update()-shared object, and
        // Prisma treats an undefined field as "leave unchanged," which
        // would leave a stale cutoff/late-price on a tier whose price (or
        // cutoff) was just changed away from qualifying for either.
        freeCutoff: lateFeePrice ? freeCutoff : null,
        lateFeePrice: lateFeePrice ?? null,
      };
      const found = t.id ? existing.find((e) => e.id === t.id) : undefined;
      if (found) {
        if (common.quantity < found.sold) {
          throw new BadRequestException(`"${found.name}" already sold ${found.sold} — can't reduce quantity below that`);
        }
        ops.push(this.prisma.ticketTier.update({ where: { id: found.id }, data: common }));
      } else {
        ops.push(this.prisma.ticketTier.create({ data: { eventId, ...common } }));
      }
    }
    for (const t of toRemove) ops.push(this.prisma.ticketTier.delete({ where: { id: t.id } }));

    if (ops.length) await this.prisma.$transaction(ops);
  }

  async attendees(userId: string, eventId: string) {
    const org = await this.orgAccess.require(userId, 'Attendees & check-in', 'view');
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    if (!this.canAccessEvent(event, org.id)) throw new ForbiddenException();

    const bookings = await this.prisma.booking.findMany({
      where: { eventId },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { username: true, avatarUrl: true, discoverable: true } } },
    });
    // promoterRef is a bare slug, not a Prisma relation — batch-resolved
    // once for every distinct slug in this event's bookings (same pattern
    // promoterPayouts() below already uses) rather than one lookup per
    // booking, so the scanner can show which promoter gets credit for a
    // paid sale, not just for the separate free-entry-pass guest list.
    const promoterSlugs = [...new Set(bookings.map((b) => b.promoterRef).filter((s): s is string => !!s))];
    const promoterNames = promoterSlugs.length
      ? new Map((await this.prisma.promoter.findMany({ where: { slug: { in: promoterSlugs } }, select: { slug: true, name: true } })).map((p) => [p.slug, p.name]))
      : new Map<string, string>();
    return bookings.flatMap((b) => {
      // Check-in happens once per booking (one QR, scanned at the gate for
      // the whole party) — the real BookingsService.checkIn only ever flips
      // Booking.checkedIn, never the per-guest `g.checkedIn` in this JSON
      // (that field is initialized false at creation and never written to
      // again). Reading b.checkedIn here means every guest in the party
      // reflects the real scan instead of always showing "not checked in".
      const guests = b.guests as { name: string; checkedIn: boolean; gender?: string; whatsapp?: string }[];
      return guests.map((g, i) => ({
        bookingId: b.id,
        bookingStatus: b.status,
        tierName: b.tierName,
        name: g.name,
        // guests[0] is always the buyer (see BookingsService.create/adminCreate
        // — mainGuest is unshifted onto the front of the array at creation,
        // never reordered after) — lets the scanner group a multi-guest
        // booking's search results under the buyer's name regardless of
        // which guest's name actually matched the search.
        isMainGuest: i === 0,
        // Only the main guest maps to a real Prebooze account (the buyer,
        // b.userId) — +1s are free-text names typed at checkout with no
        // account of their own, so they never get a profile link.
        // discoverable:false hides them from GET /people's browse listing
        // but never blocks a direct /u/:username visit (same "findable vs
        // reachable" split PersonProfile.tsx's own attendanceVisibility
        // check already enforces on the profile content itself) — omitting
        // the username here as well would just make an event's own
        // organizer/venue unable to identify their own paying customer,
        // which isn't what discoverable is for.
        username: i === 0 ? b.user.username ?? undefined : undefined,
        avatarUrl: i === 0 ? b.user.avatarUrl ?? undefined : undefined,
        gender: g.gender,
        whatsapp: g.whatsapp ?? b.whatsapp,
        checkedIn: b.checkedIn,
        coverCharge: b.coverCharge,
        total: b.total,
        // The tier's own price at purchase, unaffected by a coupon/wallet
        // credit that later zeroed out `total` — the scanner uses this
        // (not total) to tell a genuinely free tier apart from a paid tier
        // discounted to ₹0, which is still a real paid-tier sale.
        subtotal: b.subtotal,
        promoterName: b.promoterRef ? promoterNames.get(b.promoterRef) : undefined,
        // Self-checkout (guest paid via Razorpay/PhonePe) sets paymentId,
        // never paymentMethod; staff-recorded manual/comp bookings are the
        // reverse (BookingsService.create vs .adminCreate) — the two fields
        // are mutually exclusive there. An org-initiated offline booking
        // breaks that rule though (payment-link mode sets BOTH a real
        // paymentId AND bookingSource:'offline'), so bookingSource is
        // checked first — otherwise a payment-link booking misleadingly
        // showed as a normal "Online" self-checkout at the door.
        paymentMethod: b.bookingSource === 'offline'
          ? (b.offlinePaymentMode === 'self_collected' ? 'Offline · paid to organizer' : 'Offline · paid via link')
          : (b.paymentId ? 'Online' : b.paymentMethod ?? '—'),
        bookingSource: b.bookingSource,
        offlinePaymentMode: b.offlinePaymentMode,
      }));
    });
  }

  /** Booking-level view across every one of this organizer's events, same
   * shape as admin's Bookings page (one row per booking, not per guest) —
   * attendees() above stays per-guest for the scanner/dashboard, which
   * genuinely need one row per person; this is for a real "what did I
   * sell" register, event-grouped with a live/past split, built
   * client-side the same way admin's Bookings.tsx does it. */
  async bookings(userId: string) {
    const org = await this.orgAccess.require(userId, 'Attendees & check-in', 'view');
    return this.prisma.booking.findMany({
      where: { event: { OR: [{ organizerId: org.id }, { collaboratorOrganizerIds: { has: org.id } }] } },
      select: {
        id: true, mainGuest: true, whatsapp: true, tierName: true, qty: true, total: true, status: true, checkedIn: true, createdAt: true,
        bookingSource: true, offlinePaymentMode: true,
        event: { select: { id: true, title: true, date: true, durationHrs: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Single, real source of truth for "how many bookings / how much have I
   * collected online vs offline" — RN's and web's own Dashboard screens
   * each used to derive "Total bookings" from OrganizerLedgerTx's 'sale'
   * entries instead, which silently under-counts by one for every
   * self-collected offline booking (that path deliberately posts no 'sale'
   * entry — see prepareOfflineBooking's own doc comment — since the
   * organizer already holds that cash directly, only Prebooze's commission
   * is a ledger event). That divergence is exactly what showed up as a
   * real organizer-reported mismatch against admin's own booking count
   * (2026-09-26) — this counts real confirmed Booking rows instead, the
   * same definition admin already uses, so all three surfaces agree. */
  async bookingStats(userId: string) {
    const org = await this.orgAccess.require(userId, 'Attendees & check-in', 'view');
    const confirmed = await this.prisma.booking.findMany({
      where: { event: { OR: [{ organizerId: org.id }, { collaboratorOrganizerIds: { has: org.id } }] }, status: 'confirmed' },
      select: { total: true, bookingSource: true, userId: true },
    });
    const revenueOnline = confirmed.filter((b) => b.bookingSource === 'online').reduce((a, b) => a + b.total, 0);
    const revenueOffline = confirmed.filter((b) => b.bookingSource === 'offline').reduce((a, b) => a + b.total, 0);
    return {
      totalBookings: confirmed.length,
      totalCustomers: new Set(confirmed.map((b) => b.userId)).size,
      revenueOnline,
      revenueOffline,
      revenueTotal: revenueOnline + revenueOffline,
    };
  }

  /** Single-booking detail, organizer-scoped equivalent of admin's
   * BookingsService.adminGet — same field set (fee breakdown, coupon,
   * wallet credit, guest list, refund state, promoter attribution, QR),
   * minus admin-only internal fields (adminNote is a staff-only handoff
   * note, never meant for an organizer to see) and minus every admin
   * mutation action (refund approve/decline/retry — those stay
   * admin-only; an organizer can see a refund's status here but not act
   * on it). Real gap found 2026-09-24: neither this endpoint nor an
   * organizer-web/RN screen to call it existed at all — both apps' own
   * booking views were list-only (id/guest/qty/total/status), so an
   * organizer had no way to see the same detail admin staff already can,
   * despite fielding the guest's questions about it themselves first. */
  async bookingDetail(userId: string, id: string) {
    const org = await this.orgAccess.require(userId, 'Attendees & check-in', 'view');
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: { user: { select: { name: true, phone: true, email: true } }, event: { include: { venue: true, organizer: true } } },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (!this.canAccessEvent(booking.event, org.id)) throw new ForbiddenException();

    const promoter = booking.promoterRef
      ? await this.prisma.promoter.findUnique({ where: { slug: booking.promoterRef }, select: { id: true, name: true, slug: true } })
      : null;
    // Staff audit trail (2026-09-25) — which real staff/owner account
    // actually created this offline booking, resolved from the plain
    // scalar Booking.createdByUserId (no formal relation, see its own
    // schema comment). null for every ordinary online booking.
    const createdBy = booking.createdByUserId
      ? await this.prisma.user.findUnique({ where: { id: booking.createdByUserId }, select: { name: true, phone: true } })
      : null;
    const { adminNote, ...rest } = booking;
    // Same GST-breakup gap as admin's adminGet — see its own doc comment.
    const invoice = await this.prisma.invoice.findFirst({
      where: { type: 'booking', refId: id },
      select: { gstPct: true, gstAmount: true, igstAmount: true },
    });
    return { ...rest, promoter, createdBy, gst: invoice ?? null };
  }

  // ---------- coupons ----------
  async coupons(userId: string) {
    const org = await this.orgAccess.require(userId, 'Coupons', 'view');
    return this.prisma.coupon.findMany({ where: { organizerId: org.id }, orderBy: { validTill: 'desc' } });
  }

  async upsertCoupon(
    userId: string,
    body: {
      id?: string;
      code?: string;
      type?: 'percent' | 'flat';
      value?: number;
      maxDiscount?: number;
      usageLimit?: number;
      perUserLimit?: number;
      eventScope?: string;
      validTill?: string;
      firstTimeOnly?: boolean;
      status?: 'active' | 'paused';
      gender?: string;
      description?: string;
    },
  ) {
    const org = await this.orgAccess.require(userId, 'Coupons', 'edit');

    if (body.eventScope && body.eventScope !== 'all') {
      const owns = await this.prisma.event.findFirst({ where: { organizerId: org.id, title: body.eventScope } });
      if (!owns) throw new BadRequestException(`You don't have an event titled "${body.eventScope}"`);
    }

    if (body.id) {
      const existing = await this.prisma.coupon.findUnique({ where: { id: body.id } });
      if (!existing) throw new NotFoundException('Coupon not found');
      if (existing.organizerId !== org.id) throw new ForbiddenException();
      return this.prisma.coupon.update({
        where: { id: body.id },
        data: {
          type: body.type,
          value: body.value,
          maxDiscount: body.maxDiscount,
          usageLimit: body.usageLimit,
          perUserLimit: body.perUserLimit,
          eventScope: body.eventScope,
          validTill: body.validTill ? new Date(body.validTill) : undefined,
          firstTimeOnly: body.firstTimeOnly,
          status: body.status,
          gender: body.gender,
          description: body.description,
        },
      });
    }

    if (!body.code?.trim()) throw new BadRequestException('code is required');
    const code = body.code.trim().toUpperCase();
    if (await this.prisma.coupon.findUnique({ where: { code } })) throw new BadRequestException('This code is already in use');

    return this.prisma.coupon.create({
      data: {
        code,
        type: body.type ?? 'flat',
        value: body.value ?? 0,
        maxDiscount: body.maxDiscount,
        usageLimit: body.usageLimit ?? 100,
        perUserLimit: body.perUserLimit ?? 1,
        eventScope: body.eventScope ?? 'all',
        validTill: body.validTill ? new Date(body.validTill) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        firstTimeOnly: !!body.firstTimeOnly,
        status: body.status ?? 'active',
        gender: body.gender ?? 'all',
        description: body.description,
        organizerId: org.id,
      },
    });
  }

  // Coupon has no redemption join table — `used` is just a counter and
  // Booking stores the applied code as a plain string, not a foreign key —
  // so a hard delete here is safe (no orphaned rows to worry about, unlike
  // deleting an Event).
  async deleteCoupon(userId: string, id: string) {
    const org = await this.orgAccess.require(userId, 'Coupons', 'edit');
    const existing = await this.prisma.coupon.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Coupon not found');
    if (existing.organizerId !== org.id) throw new ForbiddenException();
    await this.prisma.coupon.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- payouts ----------
  /** Real gap closed 2026-09-28: an organizer's Transactions page only ever
   * showed the single net ledger `amount` per row — no way to see that it's
   * ticket subtotal minus Prebooze's commission (or, for a self-collected
   * offline booking, minus commission+fee+GST since they're holding the
   * guest's full payment directly) without asking support. Every row with
   * a `bookingId` gets its real breakup joined in here from Booking/Invoice
   * so the app can show it plainly instead of one opaque number. */
  async payouts(userId: string) {
    const org = await this.orgAccess.require(userId, 'Payouts & withdrawals', 'view');
    const [agg, ledger] = await Promise.all([
      this.prisma.organizerLedgerTx.aggregate({ where: { organizerId: org.id }, _sum: { amount: true } }),
      this.prisma.organizerLedgerTx.findMany({ where: { organizerId: org.id }, orderBy: { createdAt: 'desc' } }),
    ]);

    const bookingIds = [...new Set(ledger.map((t) => t.bookingId).filter((id): id is string => !!id))];
    const [bookings, invoices] = bookingIds.length
      ? await Promise.all([
          this.prisma.booking.findMany({ where: { id: { in: bookingIds } }, select: { id: true, subtotal: true, fee: true, commission: true, offlinePaymentMode: true } }),
          this.prisma.invoice.findMany({ where: { type: 'booking', refId: { in: bookingIds } }, select: { refId: true, gstAmount: true } }),
        ])
      : [[], []];
    const bookingById = new Map(bookings.map((b) => [b.id, b]));
    const gstByBookingId = new Map(invoices.map((i) => [i.refId, i.gstAmount]));

    const ledgerWithBreakup = ledger.map((t) => {
      const b = t.bookingId ? bookingById.get(t.bookingId) : undefined;
      if (!b) return t;
      const gstAmount = gstByBookingId.get(t.bookingId!) ?? 0;
      return {
        ...t,
        bookingBreakup: {
          subtotal: b.subtotal, fee: b.fee, gstAmount, commission: b.commission,
          // Self-collected: guest paid the organizer directly, so fee+GST
          // were never split off by a gateway — they're part of what the
          // organizer owes back, alongside commission. Every other flow
          // (online checkout, offline payment-link): Prebooze collects
          // fee+GST straight from the guest via the gateway, so they never
          // touch the organizer's side at all — only commission does.
          includesFeeAndGst: b.offlinePaymentMode === 'self_collected',
          // GST on Prebooze's own commission (added on top, never carved
          // from it) + TCS withheld under the organizer's own GSTIN —
          // snapshotted on this row at sale time, see OrganizerLedgerTx's
          // schema comment for why these aren't recomputed here.
          commissionGstAmount: t.commissionGstAmount, tcsAmount: t.tcsAmount,
        },
      };
    });

    return { balance: agg._sum.amount ?? 0, ledger: ledgerWithBreakup };
  }

  /** Per-event, per-promoter breakdown of what this organizer owes each
   * promoter — the mirror image of PromoterService.perEventEarnings, same
   * two components (live per-head off arrivals, locked-in commission off
   * Booking.promoterCommission) and same settlement-status source, just
   * grouped by promoter instead of assumed to be "me". */
  async promoterPayouts(userId: string) {
    const org = await this.orgAccess.require(userId, 'Promoters', 'view');
    const events = await this.prisma.event.findMany({
      where: { organizerId: org.id },
      select: { id: true, title: true, date: true, promoterConfig: true },
    });
    const eventIds = events.map((e) => e.id);
    const eventById = new Map(events.map((e) => [e.id, e]));
    if (!eventIds.length) return [];

    const [arrivedGuests, bookings] = await Promise.all([
      this.prisma.promoterGuest.findMany({ where: { eventId: { in: eventIds }, arrived: true }, select: { eventId: true, promoterSlug: true } }),
      this.prisma.booking.findMany({ where: { eventId: { in: eventIds }, status: 'confirmed', promoterCommission: { gt: 0 } }, select: { eventId: true, promoterRef: true, promoterCommission: true } }),
    ]);

    const slugs = new Set<string>([...arrivedGuests.map((g) => g.promoterSlug), ...bookings.map((b) => b.promoterRef).filter((s): s is string => !!s)]);
    const promoters = await this.prisma.promoter.findMany({ where: { slug: { in: [...slugs] } }, select: { id: true, slug: true, name: true } });
    const promoterBySlug = new Map(promoters.map((p) => [p.slug, p]));

    const settlements = await this.prisma.promoterEventSettlement.findMany({
      where: { eventId: { in: eventIds }, promoterId: { in: promoters.map((p) => p.id) } },
    });
    const settlementByKey = new Map(settlements.map((s) => [`${s.eventId}::${s.promoterId}`, s]));

    const rows = new Map<string, { eventId: string; eventTitle: string; eventDate: Date; promoterId: string; promoterName: string; perHead: number; commission: number }>();
    const ensure = (eventId: string, slug: string) => {
      const promoter = promoterBySlug.get(slug);
      if (!promoter) return null;
      const key = `${eventId}::${promoter.id}`;
      let row = rows.get(key);
      if (!row) {
        const event = eventById.get(eventId)!;
        row = { eventId, eventTitle: event.title, eventDate: event.date, promoterId: promoter.id, promoterName: promoter.name, perHead: 0, commission: 0 };
        rows.set(key, row);
      }
      return row;
    };

    for (const g of arrivedGuests) {
      const cfg = eventById.get(g.eventId)?.promoterConfig as unknown as
        { enabled?: boolean; perHeadPayout?: boolean; perHeadAmount?: number; allowedPromoters?: string[]; guestListPromoters?: string[] } | null;
      const glp = cfg?.guestListPromoters ?? cfg?.allowedPromoters ?? [];
      if (!cfg?.enabled || !cfg.perHeadPayout || !glp.includes(g.promoterSlug)) continue;
      const row = ensure(g.eventId, g.promoterSlug);
      if (row) row.perHead += cfg.perHeadAmount ?? 0;
    }
    for (const b of bookings) {
      if (!b.promoterRef) continue;
      const row = ensure(b.eventId, b.promoterRef);
      if (row) row.commission += b.promoterCommission;
    }

    return [...rows.values()]
      .map((r) => ({ ...r, total: r.perHead + r.commission, status: settlementByKey.get(`${r.eventId}::${r.promoterId}`)?.status ?? 'pending' }))
      .sort((a, b) => b.eventDate.getTime() - a.eventDate.getTime());
  }

  /** Promoter-centric roster for the organizer's own "Promoters" page — same
   * numbers promoterPayouts() computes per event, rolled up per promoter
   * with their profile + FULL bank details attached (bankAccountNumber, not
   * just bankLast4 — the organizer is the one who actually has to wire this
   * money, same "give whoever executes the payout the real number"
   * precedent as admin/organizer's own bank details). Includes promoters
   * allowed on an event with zero earnings yet too, since the organizer
   * still wants their contact on file the moment they're added. */
  async promoters(userId: string) {
    const org = await this.orgAccess.require(userId, 'Promoters', 'view');
    const events = await this.prisma.event.findMany({
      where: { organizerId: org.id },
      select: { id: true, title: true, date: true, promoterConfig: true },
    });
    const eventIds = events.map((e) => e.id);
    const eventById = new Map(events.map((e) => [e.id, e]));
    if (!eventIds.length) return [];

    const allowedSlugs = new Set<string>();
    for (const e of events) {
      const cfg = e.promoterConfig as unknown as { allowedPromoters?: string[] } | null;
      (cfg?.allowedPromoters ?? []).forEach((s) => allowedSlugs.add(s));
    }
    if (!allowedSlugs.size) return [];

    const [arrivedGuests, bookings, promoters] = await Promise.all([
      this.prisma.promoterGuest.findMany({ where: { eventId: { in: eventIds }, arrived: true }, select: { eventId: true, promoterSlug: true } }),
      this.prisma.booking.findMany({ where: { eventId: { in: eventIds }, status: 'confirmed', promoterCommission: { gt: 0 } }, select: { eventId: true, promoterRef: true, promoterCommission: true } }),
      this.prisma.promoter.findMany({
        where: { slug: { in: [...allowedSlugs] } },
        select: {
          id: true, slug: true, name: true, city: true, bio: true, contact: true, verified: true,
          bankName: true, bankAccountNumber: true, bankLast4: true, accountHolderName: true, ifsc: true,
        },
      }),
    ]);
    const promoterBySlug = new Map(promoters.map((p) => [p.slug, p]));

    const settlements = await this.prisma.promoterEventSettlement.findMany({
      where: { eventId: { in: eventIds }, promoterId: { in: promoters.map((p) => p.id) } },
    });

    const perPromoter = new Map<string, { perHead: number; commission: number; events: Set<string> }>();
    const ensure = (promoterId: string) => {
      let row = perPromoter.get(promoterId);
      if (!row) {
        row = { perHead: 0, commission: 0, events: new Set() };
        perPromoter.set(promoterId, row);
      }
      return row;
    };

    for (const g of arrivedGuests) {
      const cfg = eventById.get(g.eventId)?.promoterConfig as unknown as
        { enabled?: boolean; perHeadPayout?: boolean; perHeadAmount?: number; allowedPromoters?: string[]; guestListPromoters?: string[] } | null;
      const glp = cfg?.guestListPromoters ?? cfg?.allowedPromoters ?? [];
      if (!cfg?.enabled || !cfg.perHeadPayout || !glp.includes(g.promoterSlug)) continue;
      const promoter = promoterBySlug.get(g.promoterSlug);
      if (!promoter) continue;
      const row = ensure(promoter.id);
      row.perHead += cfg.perHeadAmount ?? 0;
      row.events.add(g.eventId);
    }
    for (const b of bookings) {
      if (!b.promoterRef) continue;
      const promoter = promoterBySlug.get(b.promoterRef);
      if (!promoter) continue;
      const row = ensure(promoter.id);
      row.commission += b.promoterCommission;
      row.events.add(b.eventId);
    }

    return promoters
      .map((p) => {
        const agg = perPromoter.get(p.id) ?? { perHead: 0, commission: 0, events: new Set<string>() };
        const receivedEventIds = new Set(settlements.filter((s) => s.promoterId === p.id && s.status === 'received').map((s) => s.eventId));
        const pendingEvents = [...agg.events].filter((id) => !receivedEventIds.has(id)).length;
        return {
          promoterId: p.id, promoterSlug: p.slug, promoterName: p.name, city: p.city, bio: p.bio, contact: p.contact, verified: p.verified,
          bankName: p.bankName, bankAccountNumber: p.bankAccountNumber, bankLast4: p.bankLast4, accountHolderName: p.accountHolderName, ifsc: p.ifsc,
          eventCount: agg.events.size, totalOwed: agg.perHead + agg.commission, pendingEvents,
        };
      })
      .sort((a, b) => b.totalOwed - a.totalOwed);
  }

  // ---------- payment profiles (bank accounts to withdraw to) ----------
  /** Self-serve, no admin review — decoupled from identity verification
   * (Organizer.verified) entirely. An organizer can hold several of these
   * (different legal entities/accounts); withdraw() always pays out to
   * whichever is isDefault. Same "Payouts & withdrawals" gate withdraw()
   * itself uses, since this is exactly as sensitive as withdrawing. */
  async listPaymentProfiles(userId: string) {
    const org = await this.orgAccess.require(userId, 'Payouts & withdrawals', 'view');
    return this.prisma.paymentProfile.findMany({ where: { organizerId: org.id }, orderBy: { createdAt: 'asc' } });
  }

  private validatePaymentProfileInput(data: {
    legalName?: string | null; businessAddress?: string | null; country?: string | null; state?: string | null; city?: string | null; pincode?: string | null;
    bankAccountNumber?: string | null; accountHolderName?: string | null; ifsc?: string | null; branch?: string | null;
    pan?: string | null; gstin?: string | null; noGst?: boolean | null;
  }) {
    if (!data.legalName?.trim()) throw new BadRequestException('Company/Firm/LLP/Individual name is required');
    if (!data.businessAddress?.trim()) throw new BadRequestException('Business address is required');
    if (!data.bankAccountNumber?.trim() || !data.accountHolderName?.trim() || !data.ifsc?.trim()) {
      throw new BadRequestException('Full bank account details are required');
    }
    if (!data.pan?.trim()) throw new BadRequestException('PAN is required');
    if (!data.noGst && !data.gstin?.trim()) throw new BadRequestException('GSTIN is required, or tick "I don\'t have a GSTIN"');
  }

  async createPaymentProfile(userId: string, data: {
    legalName: string; businessAddress: string; country?: string; state?: string; city?: string; pincode?: string;
    bankAccountNumber: string; accountHolderName: string; ifsc: string; branch?: string;
    pan: string; gstin?: string; noGst?: boolean;
  }) {
    const org = await this.orgAccess.require(userId, 'Payouts & withdrawals', 'edit');
    this.validatePaymentProfileInput(data);
    const bankAccountNumber = data.bankAccountNumber.trim();
    const isFirst = (await this.prisma.paymentProfile.count({ where: { organizerId: org.id } })) === 0;
    return this.prisma.paymentProfile.create({
      data: {
        organizerId: org.id,
        isDefault: isFirst,
        legalName: data.legalName.trim(),
        businessAddress: data.businessAddress.trim(),
        country: data.country?.trim(),
        state: data.state?.trim(),
        city: data.city?.trim(),
        pincode: data.pincode?.trim(),
        bankAccountNumber,
        bankLast4: bankAccountNumber.slice(-4),
        accountHolderName: data.accountHolderName.trim(),
        ifsc: data.ifsc.trim().toUpperCase(),
        branch: data.branch?.trim(),
        pan: data.pan.trim().toUpperCase(),
        gstin: data.noGst ? null : data.gstin?.trim().toUpperCase(),
        noGst: !!data.noGst,
      },
    });
  }

  private async ownedPaymentProfile(orgId: string, id: string) {
    const profile = await this.prisma.paymentProfile.findUnique({ where: { id } });
    if (!profile || profile.organizerId !== orgId) throw new NotFoundException('Payment profile not found');
    return profile;
  }

  async updatePaymentProfile(userId: string, id: string, data: {
    legalName?: string; businessAddress?: string; country?: string; state?: string; city?: string; pincode?: string;
    bankAccountNumber?: string; accountHolderName?: string; ifsc?: string; branch?: string;
    pan?: string; gstin?: string; noGst?: boolean;
  }) {
    const org = await this.orgAccess.require(userId, 'Payouts & withdrawals', 'edit');
    const existing = await this.ownedPaymentProfile(org.id, id);
    const merged = { ...existing, ...data };
    this.validatePaymentProfileInput(merged);
    const bankAccountNumber = data.bankAccountNumber?.trim() ?? existing.bankAccountNumber;
    return this.prisma.paymentProfile.update({
      where: { id },
      data: {
        legalName: data.legalName?.trim(),
        businessAddress: data.businessAddress?.trim(),
        country: data.country?.trim(),
        state: data.state?.trim(),
        city: data.city?.trim(),
        pincode: data.pincode?.trim(),
        bankAccountNumber,
        bankLast4: bankAccountNumber.slice(-4),
        accountHolderName: data.accountHolderName?.trim(),
        ifsc: data.ifsc?.trim().toUpperCase(),
        branch: data.branch?.trim(),
        pan: data.pan?.trim().toUpperCase(),
        gstin: data.noGst ? null : data.gstin?.trim().toUpperCase(),
        noGst: data.noGst,
      },
    });
  }

  /** Deleting the current default auto-promotes the next-oldest remaining
   * profile, so withdraw() never has to special-case "default just got
   * deleted" — it always either finds exactly one default or none at all. */
  async deletePaymentProfile(userId: string, id: string) {
    const org = await this.orgAccess.require(userId, 'Payouts & withdrawals', 'edit');
    const target = await this.ownedPaymentProfile(org.id, id);
    await this.prisma.paymentProfile.delete({ where: { id } });
    if (target.isDefault) {
      const next = await this.prisma.paymentProfile.findFirst({ where: { organizerId: org.id }, orderBy: { createdAt: 'asc' } });
      if (next) await this.prisma.paymentProfile.update({ where: { id: next.id }, data: { isDefault: true } });
    }
    return { ok: true };
  }

  async setDefaultPaymentProfile(userId: string, id: string) {
    const org = await this.orgAccess.require(userId, 'Payouts & withdrawals', 'edit');
    await this.ownedPaymentProfile(org.id, id);
    await this.prisma.$transaction([
      this.prisma.paymentProfile.updateMany({ where: { organizerId: org.id, isDefault: true }, data: { isDefault: false } }),
      this.prisma.paymentProfile.update({ where: { id }, data: { isDefault: true } }),
    ]);
    return { ok: true };
  }

  async withdraw(userId: string, amount: number) {
    const org = await this.orgAccess.require(userId, 'Payouts & withdrawals', 'edit');
    // Identity verification (Organizer.verified) is a badge only — it never
    // blocks a withdrawal. The real requirement is having somewhere to send
    // the money: a default PaymentProfile. Signup no longer collects bank
    // details at all (see KycService.quickSignupOrganizer), so without this
    // guard an organizer with zero payment profiles could debit their own
    // ledger with nowhere to actually wire the money.
    const profile = await this.prisma.paymentProfile.findFirst({ where: { organizerId: org.id, isDefault: true } });
    if (!profile) throw new BadRequestException('Add a payment profile (Settings → Payment profiles) before withdrawing');
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter a valid amount');
    const agg = await this.prisma.organizerLedgerTx.aggregate({ where: { organizerId: org.id }, _sum: { amount: true } });
    const balance = agg._sum.amount ?? 0;
    if (amount > balance) throw new BadRequestException('More than your available balance');

    // Snapshot which account this specific payout went to — a later edit or
    // deletion of the profile must never change the historical record of
    // where this withdrawal actually landed. Born at withdrawalStatus
    // 'requested' (the default) — this is a request for admin to actually
    // send, not a completed payout yet (see PaymentsService.advanceWithdrawal
    // for the real request→received→initiated→processed→complete pipeline).
    const tx = await this.prisma.organizerLedgerTx.create({
      data: {
        organizerId: org.id, type: 'withdrawal', amount: -amount, note: 'Withdrawal to bank',
        paymentProfileId: profile.id, payoutBankLast4: profile.bankLast4,
        payoutAccountHolderName: profile.accountHolderName, payoutIfsc: profile.ifsc,
      },
    });
    await this.prisma.payoutStatusEvent.create({
      data: { payeeType: 'organizer', payeeId: org.id, ledgerTxId: tx.id, status: 'requested' },
    });

    // Notify the account owner, not whoever triggered it — the payout lands
    // in the owner's bank account regardless of which team member with
    // "Payouts & withdrawals" edit access clicked withdraw, so that's who
    // needs to know it happened. This is a request-received notice, not a
    // "your money is on its way" one (2026-09-18 — it used to fire the
    // 'payout_processed' template here, immediately, before any real
    // transfer had happened; that email now only fires once admin actually
    // marks the request complete).
    const user = org.userId ? await this.prisma.user.findUnique({ where: { id: org.userId } }) : null;
    if (user) {
      await this.wa.send(user.phone, 'organizer_payout', [String(amount)]).catch(() => {});
      await this.email.sendTemplate(user.email, 'payout_requested', {
        name: user.name, amount: money(amount), role: 'organizer',
      }).catch(() => {});
    }
    return { ok: true };
  }

  // ---------- abandoned carts ----------
  /** A cart is "abandoned" if it's the *most recent* hold for that user+event,
   * still `active`, and older than the hold TTL — computed lazily here, not
   * by a background job (there's no cron infra yet — see BACKEND.md). */
  async carts(userId: string) {
    const org = await this.orgAccess.require(userId, 'Abandoned carts', 'view');
    const eventIds = (
      await this.prisma.event.findMany({ where: { OR: [{ organizerId: org.id }, { collaboratorOrganizerIds: { has: org.id } }] }, select: { id: true } })
    ).map((e) => e.id);
    if (!eventIds.length) return [];

    const cutoff = new Date(Date.now() - HOLD_TTL_MS);
    const rows = await this.prisma.cart.findMany({
      where: { eventId: { in: eventIds } },
      include: { user: true, event: { include: { tiers: true } } },
      orderBy: { createdAt: 'desc' },
    });

    const seen = new Set<string>();
    const abandoned: typeof rows = [];
    for (const c of rows) {
      const key = `${c.userId}:${c.eventId}`;
      if (seen.has(key)) continue; // only the latest attempt per user+event counts
      seen.add(key);
      if (c.status === 'active' && c.createdAt < cutoff) abandoned.push(c);
    }

    return abandoned.map((c) => {
      const qtyMap = c.qtyMap as Record<string, number>;
      const tierSummary = Object.entries(qtyMap)
        .map(([tierId, n]) => {
          const t = c.event.tiers.find((tier) => tier.id === tierId);
          return t ? `${n}× ${t.name}` : null;
        })
        .filter(Boolean)
        .join(', ');
      return {
        id: c.id,
        userPhone: c.user.phone,
        userName: c.user.name || 'Guest',
        eventId: c.eventId,
        eventTitle: c.event.title,
        qty: Object.values(qtyMap).reduce((a, n) => a + n, 0),
        qtyMap,
        tierSummary,
        subtotal: c.subtotal,
        total: c.total,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
        status: 'abandoned' as const,
        remindedAt: c.remindedAt?.toISOString(),
      };
    });
  }

  // ---------- admin: minimal events review queue ----------
  // Just enough to close the loop opened by upsertEvent() — a full
  // events-approve console is Admin API work (see BACKEND.md), not this phase.
  async listForAdmin(status?: string) {
    return this.prisma.event.findMany({
      where: status ? { status: status as never } : undefined,
      include: { venue: true, organizer: true, tiers: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  // Notifies the real event owner regardless of who actually clicked
  // approve/reject at the org (a real team member with "Events & wizard"
  // edit could be the one who submitted it) — same reasoning as
  // OrganizerService.withdraw notifying org.userId, not the caller. Moved
  // to a shared notifyEventOwner() (src/common/) 2026-09-24 so
  // BookingsService's booking/abandoned-cart/refund notifications can
  // reuse the exact same owner resolution.
  private notifyEventOwner = (event: { organizerId: string | null; hostedByVenue: boolean; venueId: string | null }) => notifyEventOwner(this.prisma, event);

  async adminApprove(eventId: string) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    // Real default commission (2026-10-02) — approval used to leave
    // commission null until a staffer separately visited "Event commission
    // (per event)" and set one by hand; a forgotten event stayed invisible
    // to every payout/revenue screen (they all filter on commission != null,
    // see ReportsService.finance's `selling` filter) even though it had
    // real sales. Only applied when nothing's been set yet — an event an
    // admin already gave a negotiated rate (e.g. 5%) during a real
    // conversation with the organizer must never be silently overwritten.
    // prebooze-originals is Prebooze's own in-house organizer account —
    // charging itself a commission is a real-money wash, not a business
    // decision, so it's kept at 0% rather than the default, per the user's
    // explicit instruction (2026-10-02).
    const defaultCommission = event.organizerId === 'prebooze-originals' ? 0 : DEFAULT_COMMISSION_PCT;
    const updated = await this.prisma.event.update({
      where: { id: eventId },
      data: { status: 'approved', rejectionReason: null, rejectedSections: [], commission: event.commission ?? defaultCommission },
    });
    const owner = await this.notifyEventOwner(event);
    if (owner) {
      if (owner.email) {
        await this.email.sendTemplate(owner.email, 'event_approved', {
          name: owner.name, eventTitle: updated.title, eventSlug: updated.slug,
        }).catch(() => {});
      }
      await this.orgNotifications.notify(owner.userId, 'approved', `"${updated.title}" was approved — it's live now`, `/events/${encodeURIComponent(updated.id)}`);
    }
    await this.notifyFollowersOfNewEvent(updated);
    return updated;
  }

  /** The guest app's core follow → push → book loop — every guest following
   * this event's organizer, venue, and/or a performing lineup (bare
   * organizerId / `venue:<id>` / `lineup:<slug>` followeeKey, matching
   * SocialService.follow's key format) gets pushed the moment the event
   * goes live. Event.lineup is free-text {name, role}[] JSON, not a real
   * relation, so matching a followed lineup to it is case-insensitive name
   * matching against the real Lineup directory — same resolution
   * EventDetail.tsx already uses to decide whether a lineup entry links to
   * a real profile at all (lineups.find by lowercased name). */
  private async notifyFollowersOfNewEvent(event: { id: string; slug: string; title: string; organizerId: string | null; venueId: string | null; lineup: unknown }) {
    const keys: string[] = [];
    if (event.organizerId) keys.push(event.organizerId);
    if (event.venueId) keys.push(`venue:${event.venueId}`);

    const lineupNames = (Array.isArray(event.lineup) ? event.lineup : [])
      .map((l) => (l && typeof l === 'object' && typeof (l as { name?: unknown }).name === 'string' ? (l as { name: string }).name : null))
      .filter((n): n is string => !!n);
    if (lineupNames.length) {
      const matchedLineups = await this.prisma.lineup.findMany({
        where: { name: { in: lineupNames, mode: 'insensitive' } },
        select: { slug: true },
      });
      keys.push(...matchedLineups.map((l) => `lineup:${l.slug}`));
    }
    if (keys.length === 0) return;

    const follows = await this.prisma.follow.findMany({ where: { followeeKey: { in: keys } }, select: { followerId: true } });
    const followerIds = [...new Set(follows.map((f) => f.followerId))];
    if (followerIds.length === 0) return;

    await Promise.all(
      followerIds.map((userId) =>
        this.guestNotifications.notify(userId, 'event', `"${event.title}" just went live — tap to check it out`, event.slug).catch(() => {}),
      ),
    );
  }

  async adminReject(eventId: string, reason: string, rejectedSections: string[] = []) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    const updated = await this.prisma.event.update({ where: { id: eventId }, data: { status: 'rejected', rejectionReason: reason ?? '', rejectedSections } });
    const owner = await this.notifyEventOwner(event);
    if (owner) {
      if (owner.email) {
        const reasonBlock = reason
          ? `<p style="background:rgba(255,107,94,.08);border:1px solid rgba(255,107,94,.25);border-radius:8px;padding:10px 12px;">${reason}</p>`
          : '';
        await this.email.sendTemplate(owner.email, 'event_rejected', {
          name: owner.name, eventTitle: updated.title, reasonBlock,
        }).catch(() => {});
      }
      await this.orgNotifications.notify(owner.userId, 'rejected', `"${updated.title}" was rejected${reason ? ` — ${reason}` : ''}`, `/events/${encodeURIComponent(updated.id)}`);
    }
    return updated;
  }

  /** Lets a staffer see a pending/draft event exactly as it'll look once
   * approved, without actually approving it first — CatalogService.event()
   * otherwise 404s anything that isn't `approved` for everyone, guest and
   * staff alike (that route has no auth at all). Short-lived and scoped to
   * this one event id only (not a general "see any event" bypass) —
   * verified by CatalogController against the real event it resolves,
   * not just decoded and trusted. */
  async adminPreviewLink(eventId: string) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId }, select: { slug: true } });
    if (!event) throw new NotFoundException('Event not found');
    const token = await this.jwt.signAsync({ eventId, purpose: 'event-preview' }, { expiresIn: '2h' });
    const base = (process.env.WEB_APP_URL ?? '').replace(/\/$/, '');
    return { url: `${base}/events/${event.slug}?preview=${token}` };
  }

  // ---------- admin: per-event commission + payout flag (Reports slice) ----------
  async adminSetCommission(eventId: string, commission: number | null) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    if (commission != null && (commission < 0 || commission > 100)) throw new BadRequestException('commission must be between 0 and 100');
    // Hard-locked, not just a default (2026-10-05, confirmed with Saket
    // after a growth audit found an event on this organizer with real
    // locked-in nonzero commission mid-sale, from before this existed) —
    // prebooze-originals is Prebooze's own in-house organizer, charging
    // itself commission is a real-money wash, never a business decision
    // someone should be able to opt back into by hand. Same reasoning as
    // adminApprove's own default-commission exclusion for this organizer.
    if (event.organizerId === 'prebooze-originals' && commission !== 0) {
      throw new BadRequestException('prebooze-originals is Prebooze’s own in-house organizer — commission is permanently locked at 0%');
    }
    return this.prisma.event.update({ where: { id: eventId }, data: { commission } });
  }

  async adminSetPaidOut(eventId: string, paidOut: boolean) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    return this.prisma.event.update({ where: { id: eventId }, data: { paidOut } });
  }

  // ---------- admin: pause gate sales (Live Monitor slice) ----------
  async adminSetSalesPaused(eventId: string, paused: boolean) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    return this.prisma.event.update({ where: { id: eventId }, data: { salesPaused: paused } });
  }

  // ---------- admin: poster image (Payments/media-upload slice) ----------
  // A narrow one-field patch, kept even though full admin event CRUD exists
  // too (adminUpsertEvent, above) — EventEditorReal.tsx's own poster upload
  // step calls this directly rather than round-tripping the whole event
  // payload just to change one image.
  async adminSetPoster(eventId: string, posterUrl: string | null) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Event not found');
    return this.prisma.event.update({ where: { id: eventId }, data: { posterUrl } });
  }

  async remindCart(userId: string, id: string) {
    const org = await this.orgAccess.require(userId, 'Abandoned carts', 'edit');
    const cart = await this.prisma.cart.findUnique({ where: { id }, include: { user: true, event: { include: { venue: true } } } });
    if (!cart) throw new NotFoundException('Cart not found');
    if (!this.canAccessEvent(cart.event, org.id)) throw new ForbiddenException();

    await this.prisma.cart.update({ where: { id }, data: { remindedAt: new Date() } });
    const city = cart.event.venue?.city ?? cart.event.privateCity;
    const eventUrl = `${process.env.WEB_APP_URL ?? ''}${city ? `/${toCitySlug(city)}` : ''}/events/${cart.event.slug}`;
    // remindedAt above is set unconditionally (this cart won't be nudged
    // again even if the send below fails), so a failure needs a clear log
    // line here rather than disappearing into a silent .catch(() => {}).
    await this.wa
      .send(cart.user.phone, 'cart_reminder', [cart.user.name || 'there', cart.event.title, eventUrl])
      .catch((err) => this.log.warn(`Cart reminder WhatsApp to cart ${id} failed: ${(err as Error).message}`));
    return { ok: true };
  }
}
