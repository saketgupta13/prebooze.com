import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';

/** A shared inbox, not per-staff read receipts — matches the mock's
 * NotificationsPanel exactly (one `read` boolean per notification, visible
 * to every staff member regardless of role). Depends only on PrismaService
 * so it can be declared as a provider in any module that needs to raise a
 * notification (Organizer/Bookings/Kyc), without importing AdminModule
 * wholesale — same pattern as StaffAuthGuard/PermissionGuard elsewhere. */
@Injectable()
export class NotificationsService {
  constructor(private prisma: PrismaService) {}

  /** A Sales Person sees ONLY their own personal notifications (right now,
   * just call-back reminders and possible-conversion alerts) — never the
   * shared admin-wide feed, which has nothing to do with their job and was
   * confusing to see mixed in (real feedback 2026-12-22). A Sales Manager
   * sees every Sales Person's personal rows too — same "unrestricted view
   * across the sales team" pattern as everywhere else in this program
   * (SalesCallingController.scopeOf) — but NOT the generic shared feed
   * either (new bookings, KYC approvals, etc. are just as irrelevant to a
   * Sales Manager's job as they are to a Sales Person's — corrected
   * 2026-12-23 after an initial version wrongly included it). Everyone
   * else (Owner, other admin roles) keeps seeing only the shared feed,
   * exactly as before. */
  async list(staffId?: string, roleName?: string) {
    const where =
      roleName === 'Sales Person'
        ? { staffId }
        : roleName === 'Sales Manager'
          ? { staff: { roleName: 'Sales Person' } }
          : { staffId: null };
    return this.prisma.adminNotification.findMany({ where, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  async markRead(id: string) {
    const n = await this.prisma.adminNotification.findUnique({ where: { id } });
    if (!n) throw new NotFoundException('Notification not found');
    return this.prisma.adminNotification.update({ where: { id }, data: { read: true } });
  }

  async markAllRead() {
    await this.prisma.adminNotification.updateMany({ where: { read: false }, data: { read: true } });
    return { ok: true };
  }

  /** Fire-and-forget — never blocks the real action it's attached to. */
  async notify(icon: string, text: string, to?: string) {
    await this.prisma.adminNotification.create({ data: { icon, text, to } }).catch(() => {});
  }

  /** Same as notify(), but scoped to one Staff member — only they will
   * ever see it (see list()'s role branch above). */
  async notifyStaff(staffId: string, icon: string, text: string, to?: string) {
    await this.prisma.adminNotification.create({ data: { icon, text, to, staffId } }).catch(() => {});
  }
}
