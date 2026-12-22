import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { SalesAssignmentService } from './sales-assignment.service';

// Same 3-value vocabulary AbandonedCarts.tsx's existing follow-up editor
// already uses — kept identical rather than inventing a parallel set, so a
// cart's call history reads the same whether it was logged from the old
// single-outcome editor or this new call-log flow.
export const CART_CALL_OUTCOMES = ['no_answer', 'declined', 'will_book'] as const;
// General customer queue needs a couple more — there's no cart to infer
// intent from, so "interested"/"not_interested"/"converted"/"unreachable"
// carry meaning the cart vocabulary doesn't need to.
export const CUSTOMER_CALL_OUTCOMES = ['no_answer', 'interested', 'not_interested', 'will_book', 'converted', 'unreachable'] as const;

const OUTCOME_TO_STATUS: Record<string, string> = {
  no_answer: 'Contacted',
  interested: 'Interested',
  will_book: 'Interested',
  not_interested: 'Not interested',
  unreachable: 'Unreachable',
  converted: 'Converted',
};

/**
 * The actual queue surfaces + call-logging for the sales-calling program.
 * Visibility is the caller's job (controller passes `staffId` only when the
 * requester is a scoped Sales Person — a Sales Manager/Owner passes
 * undefined to see everyone), same convention LeadsService.scopeFor already
 * established — kept here rather than re-deriving a second scoping scheme.
 */
@Injectable()
export class SalesCallingService {
  constructor(
    private prisma: PrismaService,
    private assignment: SalesAssignmentService,
  ) {}

  async listCarts(staffId?: string) {
    return this.prisma.cart.findMany({
      where: { assignedToId: { not: null }, ...(staffId ? { assignedToId: staffId } : {}) },
      include: {
        user: { select: { name: true, phone: true, city: true } },
        event: { select: { title: true, date: true, organizer: { select: { brandName: true } } } },
        assignedTo: { select: { id: true, name: true } },
        callLogs: { orderBy: { calledAt: 'desc' } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listCustomers(staffId?: string) {
    return this.prisma.customerOutreach.findMany({
      where: staffId ? { assignedToId: staffId } : undefined,
      include: {
        user: { select: { name: true, phone: true, city: true } },
        assignedTo: { select: { id: true, name: true } },
        callLogs: { orderBy: { calledAt: 'desc' } },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /** Only the assigned Sales Person or a Sales Manager/Owner (anyone NOT
   * scoped, signalled by callerStaffId being undefined) may log a call —
   * stops one intern logging calls into someone else's queue by hand-
   * editing a request. */
  private assertOwnsCart(cart: { assignedToId: string | null }, callerStaffId?: string) {
    if (callerStaffId && cart.assignedToId !== callerStaffId) throw new ForbiddenException('Not your cart');
  }
  private assertOwnsCustomer(row: { assignedToId: string | null }, callerStaffId?: string) {
    if (callerStaffId && row.assignedToId !== callerStaffId) throw new ForbiddenException('Not your customer');
  }

  async logCartCall(cartId: string, loggedByStaffId: string, outcome: string, note: string | undefined, nextFollowUpAt: string | undefined, callerStaffId?: string) {
    if (!CART_CALL_OUTCOMES.includes(outcome as (typeof CART_CALL_OUTCOMES)[number])) throw new BadRequestException('Invalid outcome');
    const cart = await this.prisma.cart.findUnique({ where: { id: cartId } });
    if (!cart) throw new NotFoundException('Cart not found');
    this.assertOwnsCart(cart, callerStaffId);

    await this.prisma.callLog.create({ data: { staffId: loggedByStaffId, cartId, outcome, note } });
    await this.prisma.cart.update({
      where: { id: cartId },
      data: {
        contactedAt: new Date(),
        followUpOutcome: outcome,
        followUpNote: note,
        nextFollowUpAt: nextFollowUpAt ? new Date(nextFollowUpAt) : null,
        reminderSentAt: null, // fresh callback (or clearing one) always resets eligibility for its own reminder
      },
    });
  }

  async logCustomerCall(outreachId: string, loggedByStaffId: string, outcome: string, note: string | undefined, nextFollowUpAt: string | undefined, callerStaffId?: string) {
    if (!CUSTOMER_CALL_OUTCOMES.includes(outcome as (typeof CUSTOMER_CALL_OUTCOMES)[number])) throw new BadRequestException('Invalid outcome');
    const row = await this.prisma.customerOutreach.findUnique({ where: { id: outreachId } });
    if (!row) throw new NotFoundException('Customer not found');
    this.assertOwnsCustomer(row, callerStaffId);

    await this.prisma.callLog.create({ data: { staffId: loggedByStaffId, customerOutreachId: outreachId, outcome, note } });
    await this.prisma.customerOutreach.update({
      where: { id: outreachId },
      data: {
        status: OUTCOME_TO_STATUS[outcome] ?? row.status,
        callAttempts: { increment: 1 },
        lastCallAt: new Date(),
        note,
        nextFollowUpAt: nextFollowUpAt ? new Date(nextFollowUpAt) : null,
        reminderSentAt: null,
      },
    });

    // "Converted" has no cart to auto-link a booking from (unlike
    // abandoned-cart recovery) — best-effort attach to this user's most
    // recent still-unattributed confirmed booking, so a call that closed
    // right then and there doesn't need a separate manual booking-picker
    // step. A booking made through a different channel days later, or one
    // that already has its own attribution, is left alone rather than
    // guessed at.
    if (outcome === 'converted') {
      const recent = await this.prisma.booking.findFirst({
        where: { userId: row.userId, salesAttributedToId: null, status: 'confirmed' },
        orderBy: { createdAt: 'desc' },
      });
      if (recent) await this.prisma.booking.update({ where: { id: recent.id }, data: { salesAttributedToId: row.assignedToId } });
    }
  }

  /** Manager-only override — the one deliberate exception to "first touch
   * wins forever": a genuine mis-assignment correction. Moves both the
   * cart/customer row AND the underlying user's sticky attribution, same
   * as redistributeStaffBacklog does on pause/removal. */
  async reassignCart(cartId: string, newStaffId: string) {
    const cart = await this.prisma.cart.findUnique({ where: { id: cartId }, select: { userId: true } });
    if (!cart) throw new NotFoundException('Cart not found');
    await this.prisma.cart.update({ where: { id: cartId }, data: { assignedToId: newStaffId } });
    await this.prisma.user.updateMany({ where: { id: cart.userId }, data: { salesAttributedToId: newStaffId } });
  }

  async reassignCustomer(outreachId: string, newStaffId: string) {
    const row = await this.prisma.customerOutreach.findUnique({ where: { id: outreachId }, select: { userId: true } });
    if (!row) throw new NotFoundException('Customer not found');
    await this.prisma.customerOutreach.update({ where: { id: outreachId }, data: { assignedToId: newStaffId } });
    await this.prisma.user.updateMany({ where: { id: row.userId }, data: { salesAttributedToId: newStaffId } });
  }

  /** Manager-only — active Sales roster for the reassign dropdown + the
   * city-coverage/target editor. */
  async listSalesStaff() {
    return this.prisma.staff.findMany({
      where: { roleName: { in: ['Sales Manager', 'Sales Person'] } },
      select: { id: true, name: true, email: true, roleName: true, salesCities: true, salesActive: true, callTarget: true, conversionTarget: true, city: true },
      orderBy: { name: 'asc' },
    });
  }

  async updateSalesStaff(id: string, patch: { salesCities?: string[]; salesActive?: boolean; callTarget?: number | null; conversionTarget?: number | null }) {
    const staff = await this.prisma.staff.findUnique({ where: { id } });
    if (!staff) throw new NotFoundException('Staff not found');
    const wasActive = staff.salesActive;
    const updated = await this.prisma.staff.update({ where: { id }, data: patch });
    if (wasActive && patch.salesActive === false) {
      const { carts, customers } = await this.assignment.redistributeStaffBacklog(id);
      return { ...updated, redistributed: { carts, customers } };
    }
    return updated;
  }
}
