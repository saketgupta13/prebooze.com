import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma.service';

export interface StaffTokenPayload {
  staffId: string;
  roleName: string;
  email: string; // denormalized into the token for audit-trail fields (reviewedBy etc.) without an extra lookup
}

/** Staff tokens share the same JwtService/secret as guest tokens (see
 * auth/jwt.guard.ts) — kept simple rather than standing up a second signing
 * key. Cross-use is prevented by payload shape instead: this guard requires
 * `staffId`, and the guest JwtAuthGuard now requires `sub`+`phone` — a token
 * issued for one principal type is rejected outright by the other's guard,
 * not silently misread. */
@Injectable()
export class StaffAuthGuard implements CanActivate {
  constructor(
    private jwt: JwtService,
    private prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new UnauthorizedException('Missing token');
    try {
      const payload = await this.jwt.verifyAsync(token);
      if (!payload.staffId || !payload.roleName) throw new Error('not a staff token');
      // roleName is baked into the token at login time — if an admin
      // re-assigns a staffer's role afterward (e.g. promoting someone to
      // Sales Manager), their existing session otherwise keeps acting on
      // the OLD role for up to 12h, since PermissionGuard/scopeOf() both
      // just read req.staff.roleName straight off the token (real bug hit
      // 2026-12-23: a role change didn't take effect until re-login).
      // Re-reading the live roleName here, once per request, means a role
      // change takes effect on this staffer's very next request instead.
      const live = await this.prisma.staff.findUnique({ where: { id: payload.staffId }, select: { roleName: true } });
      if (!live) throw new Error('staff no longer exists');
      req.staff = { ...payload, roleName: live.roleName } as StaffTokenPayload;
      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }
}
