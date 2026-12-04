import { BadRequestException, Body, Controller, Get, HttpCode, Patch, Post, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt.guard';
import { StorageService } from '../kyc/storage.service';

class RequestOtpDto {
  @IsString() @IsNotEmpty() phone!: string;
}
class VerifyOtpDto {
  @IsString() @IsNotEmpty() requestId!: string;
  @IsString() @IsNotEmpty() code!: string;
  // Required unless the phone already has a name on file (AuthService.
  // verifyOtp enforces this — the DTO can't tell which case it is without
  // a DB lookup) — see requestOtp's `existingName` for how the OTP screen
  // pre-fills this for a returning guest instead of asking again.
  @IsString() @IsOptional() name?: string;
  // Only meaningful for a brand-new signup (see AuthService.verifyOtp) —
  // the frontend already knows its own cookie-consent choice at this
  // point, so a new User row can be created with the real value instead
  // of always defaulting to false and needing a separate sync call right after.
  @IsBoolean() @IsOptional() marketingConsent?: boolean;
}

@Controller()
export class AuthController {
  constructor(
    private auth: AuthService,
    private storage: StorageService,
  ) {}

  @Post('auth/otp')
  requestOtp(@Body() dto: RequestOtpDto) {
    return this.auth.requestOtp(dto.phone);
  }

  @Post('auth/verify')
  verify(
    @Body() dto: VerifyOtpDto,
    @Req()
    req: {
      headers: { 'user-agent'?: string; 'x-forwarded-for'?: string; 'x-client-platform'?: string };
      socket?: { remoteAddress?: string };
    },
  ) {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress;
    // Same X-Client-Platform convention as BookingsController's platformOf —
    // prebooze-guest's apiFetch sends 'app' on every request, the website
    // sends nothing, which falls back to 'web'. See User.lastLoginPlatform.
    const platform: 'app' | 'web' = req.headers['x-client-platform'] === 'app' ? 'app' : 'web';
    return this.auth.verifyOtp(dto.requestId, dto.code, dto.name, { ip, userAgent: req.headers['user-agent'], marketingConsent: dto.marketingConsent, platform });
  }

  @Post('auth/logout')
  @HttpCode(204)
  logout() {
    // stateless JWT — the client discards its token
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() req: { user: { sub: string } }) {
    return this.auth.me(req.user.sub);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard)
  updateMe(@Req() req: { user: { sub: string } }, @Body() patch: Record<string, unknown>) {
    return this.auth.updateMe(req.user.sub, patch);
  }

  @Post('me/delete')
  @UseGuards(JwtAuthGuard)
  deleteAccount(@Req() req: { user: { sub: string } }) {
    return this.auth.deleteAccount(req.user.sub);
  }

  /** Real guest avatar upload — same local-disk StorageService as every
   * other role's logo upload (organizer/venue/lineup), just guest-scoped.
   * Guests had no real photo upload at all before this. */
  @Post('me/upload')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } }))
  async upload(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('file is required (max 20MB)');
    return { url: await this.storage.save(file) };
  }

  /** Awards the one-time 10%-off coupon for finishing the soft-required
   * "complete your profile" step — see AuthService.claimProfileCompletionReward
   * for the real field-completeness check and idempotency (a second call
   * after the first successful claim just returns the same code again). */
  @Post('me/complete-profile-reward')
  @UseGuards(JwtAuthGuard)
  claimProfileCompletionReward(@Req() req: { user: { sub: string } }) {
    return this.auth.claimProfileCompletionReward(req.user.sub);
  }

  @Post('me/phone/request-change')
  @UseGuards(JwtAuthGuard)
  requestPhoneChange(@Req() req: { user: { sub: string } }, @Body('newPhone') newPhone: string) {
    return this.auth.requestPhoneChange(req.user.sub, newPhone);
  }

  @Post('me/phone/confirm-change')
  @UseGuards(JwtAuthGuard)
  confirmPhoneChange(@Req() req: { user: { sub: string } }, @Body() dto: VerifyOtpDto) {
    return this.auth.confirmPhoneChange(req.user.sub, dto.requestId, dto.code);
  }
}
