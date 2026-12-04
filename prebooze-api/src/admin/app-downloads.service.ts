import { Injectable, Logger } from '@nestjs/common';
import { createSign } from 'crypto';
import { readFileSync } from 'fs';
import { gunzipSync } from 'zlib';
import { PrismaService } from '../prisma.service';

const ANDROID_PACKAGES = { partners: 'com.prebooze.partners', guest: 'com.prebooze.guest' } as const;
const IOS_APP_IDS = { partners: '6820904147', guest: '6830486402' } as const;
const PLAY_BUCKET = 'pubsite_prod_8130942309723682855';

type AppKey = keyof typeof ANDROID_PACKAGES;

interface DailyPoint {
  date: string;
  installs: number;
}

export interface PlatformDownloads {
  total: number;
  activeInstalls: number | null;
  // Full daily history for every day the store has reported, not just a
  // trailing window — the store's own export is small enough (one row per
  // day since the app's first report) that truncating it hid real data.
  history: DailyPoint[];
  status: 'ok' | 'pending';
}

export interface CityInstalls {
  city: string;
  count: number;
}

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');

/** Real Play Store + App Store download numbers for prebooze-admin's
 * dashboard — see Coupon.platformRestriction-adjacent memory for why we
 * care about app vs web at all. Android reads Play Console's "Download
 * reports" CSV export straight out of the linked GCS bucket (the service
 * account already has read access, confirmed 2026-12-04 — no extra IAM
 * grant needed). iOS uses App Store Connect's Analytics Reports API
 * ("App Downloads Standard") — Apple only starts generating that report
 * once an ONGOING analyticsReportRequest exists for the app, and the
 * first instance isn't ready for ~24-48h after that request is created,
 * so iosDownloads() returns status:'pending' with zeros until Apple has
 * actually generated one. */
@Injectable()
export class AppDownloadsService {
  private readonly log = new Logger('AppDownloads');
  private androidToken: { token: string; exp: number } | null = null;
  private iosToken: { token: string; exp: number } | null = null;
  // appId -> "App Downloads Standard" report id within its ongoing request, cached for process lifetime
  private iosReportId: Record<string, string> = {};

  async overview(): Promise<{ android: Record<AppKey, PlatformDownloads>; ios: Record<AppKey, PlatformDownloads> }> {
    const [androidPartners, androidGuest, iosPartners, iosGuest] = await Promise.all([
      this.androidDownloads(ANDROID_PACKAGES.partners).catch((e) => this.failed(e)),
      this.androidDownloads(ANDROID_PACKAGES.guest).catch((e) => this.failed(e)),
      this.iosDownloads(IOS_APP_IDS.partners).catch((e) => this.failed(e)),
      this.iosDownloads(IOS_APP_IDS.guest).catch((e) => this.failed(e)),
    ]);
    return {
      android: { partners: androidPartners, guest: androidGuest },
      ios: { partners: iosPartners, guest: iosGuest },
    };
  }

  constructor(private prisma: PrismaService) {}

  private failed(e: unknown): PlatformDownloads {
    this.log.error('app-downloads fetch failed', e as Error);
    return { total: 0, activeInstalls: null, history: [], status: 'pending' };
  }

  /** City breakdown of INSTALLED guests, not raw downloads — neither store
   * exposes city-level download data (country is the finest grain either
   * gives developers), so this joins the same real signal the push
   * broadcast audience uses: a registered app:'guest' PushToken, by that
   * user's self-reported City. Narrower than true downloads (misses
   * installs that never logged in / registered a token) but it's real,
   * identifiable data, not a guess. */
  async citiesBreakdown(): Promise<CityInstalls[]> {
    const tokens = await this.prisma.pushToken.findMany({ where: { app: 'guest' }, select: { userId: true }, distinct: ['userId'] });
    if (!tokens.length) return [];
    const users = await this.prisma.user.findMany({ where: { id: { in: tokens.map((t) => t.userId) } }, select: { city: true } });
    const counts = new Map<string, number>();
    for (const u of users) {
      const city = u.city?.trim() || 'Unknown';
      counts.set(city, (counts.get(city) ?? 0) + 1);
    }
    return [...counts.entries()].map(([city, count]) => ({ city, count })).sort((a, b) => b.count - a.count);
  }

  // ---------- Android ----------

  private async androidAccessToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.androidToken && this.androidToken.exp > now + 60) return this.androidToken.token;
    const saPath = process.env.PLAY_SERVICE_ACCOUNT_PATH;
    if (!saPath) throw new Error('PLAY_SERVICE_ACCOUNT_PATH not set');
    const sa = JSON.parse(readFileSync(saPath, 'utf8'));
    const header = { alg: 'RS256', typ: 'JWT' };
    const payload = {
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/devstorage.read_only',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    };
    const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
    const assertion = `${unsigned}.${signature}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (!res.ok) throw new Error(`Google token error: ${await res.text()}`);
    const tok = (await res.json()) as { access_token: string; expires_in: number };
    this.androidToken = { token: tok.access_token, exp: now + tok.expires_in };
    return tok.access_token;
  }

  private async androidDownloads(pkg: string): Promise<PlatformDownloads> {
    const token = await this.androidAccessToken();
    const listRes = await fetch(
      `https://storage.googleapis.com/storage/v1/b/${PLAY_BUCKET}/o?prefix=${encodeURIComponent(`stats/installs/installs_${pkg}_`)}&maxResults=1000`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!listRes.ok) throw new Error(`GCS list error: ${await listRes.text()}`);
    const { items } = (await listRes.json()) as { items?: { name: string }[] };
    const overviewFiles = (items ?? []).map((i) => i.name).filter((n) => n.endsWith('_overview.csv'));

    const rows: DailyPoint[] = [];
    let activeInstalls: number | null = null;
    let latestDate = '';
    for (const name of overviewFiles) {
      const fileRes = await fetch(
        `https://storage.googleapis.com/storage/v1/b/${PLAY_BUCKET}/o/${encodeURIComponent(name)}?alt=media`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!fileRes.ok) continue;
      let buf = Buffer.from(await fileRes.arrayBuffer());
      try {
        buf = gunzipSync(buf);
      } catch {
        // already uncompressed
      }
      const text = buf.toString('utf16le').replace(/^﻿/, '');
      const lines = text.split('\n').filter((l) => l.trim());
      const header = lines[0].split(',');
      const dailyIdx = header.indexOf('Daily Device Installs');
      const activeIdx = header.indexOf('Active Device Installs');
      const dateIdx = header.indexOf('Date');
      for (const line of lines.slice(1)) {
        const cols = line.split(',');
        const date = cols[dateIdx];
        const installs = parseInt(cols[dailyIdx], 10) || 0;
        rows.push({ date, installs });
        if (date >= latestDate) {
          latestDate = date;
          activeInstalls = parseInt(cols[activeIdx], 10) || 0;
        }
      }
    }
    rows.sort((a, b) => a.date.localeCompare(b.date));
    const total = rows.reduce((sum, r) => sum + r.installs, 0);
    return { total, activeInstalls, history: rows, status: 'ok' };
  }

  // ---------- iOS ----------

  private iosJwt(): string {
    const now = Math.floor(Date.now() / 1000);
    if (this.iosToken && this.iosToken.exp > now + 60) return this.iosToken.token;
    const keyId = process.env.APPSTORE_KEY_ID;
    const issuerId = process.env.APPSTORE_ISSUER_ID;
    const keyPath = process.env.APPSTORE_PRIVATE_KEY_PATH;
    if (!keyId || !issuerId || !keyPath) throw new Error('App Store Connect credentials not set');
    const privateKey = readFileSync(keyPath, 'utf8');
    const header = { alg: 'ES256', kid: keyId, typ: 'JWT' };
    const payload = { iss: issuerId, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1' };
    const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    // JWT ES256 needs the raw (r||s) signature format, not the DER default — dsaEncoding: 'ieee-p1363' gives that.
    const signature = createSign('SHA256')
      .update(unsigned)
      .sign({ key: privateKey, dsaEncoding: 'ieee-p1363' } as never)
      .toString('base64url');
    const token = `${unsigned}.${signature}`;
    this.iosToken = { token, exp: now + 1200 };
    return token;
  }

  private async appleFetch(url: string): Promise<Response> {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${this.iosJwt()}` } });
    if (!res.ok) throw new Error(`App Store Connect error (${url}): ${await res.text()}`);
    return res;
  }

  /** Finds (or creates) the ONGOING analyticsReportRequest for this app, then
   * the "App Downloads Standard" report within it — Apple keeps generating
   * new daily instances for as long as that request exists, so this is a
   * one-time setup per app, not a per-call thing (cached in iosReportId). */
  private async ensureIosReport(appId: string): Promise<string> {
    if (this.iosReportId[appId]) return this.iosReportId[appId];

    const reqListRes = await this.appleFetch(
      `https://api.appstoreconnect.apple.com/v1/apps/${appId}/analyticsReportRequests?filter[accessType]=ONGOING`,
    );
    const reqList = (await reqListRes.json()) as { data: { id: string }[] };
    let requestId = reqList.data[0]?.id;
    if (!requestId) {
      const createRes = await fetch('https://api.appstoreconnect.apple.com/v1/analyticsReportRequests', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.iosJwt()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: {
            type: 'analyticsReportRequests',
            attributes: { accessType: 'ONGOING' },
            relationships: { app: { data: { type: 'apps', id: appId } } },
          },
        }),
      });
      if (!createRes.ok) throw new Error(`Couldn't create analytics report request: ${await createRes.text()}`);
      const created = (await createRes.json()) as { data: { id: string } };
      requestId = created.data.id;
    }

    const reportsRes = await this.appleFetch(
      `https://api.appstoreconnect.apple.com/v1/analyticsReportRequests/${requestId}/reports?filter[name]=App Downloads Standard&limit=5`,
    );
    const reports = (await reportsRes.json()) as { data: { id: string; attributes: { name: string } }[] };
    const report = reports.data.find((r) => r.attributes.name === 'App Downloads Standard');
    if (!report) throw new Error('App Downloads Standard report not found yet — Apple may still be provisioning it');
    this.iosReportId[appId] = report.id;
    return report.id;
  }

  private async iosDownloads(appId: string): Promise<PlatformDownloads> {
    const reportId = await this.ensureIosReport(appId);
    const instancesRes = await this.appleFetch(
      `https://api.appstoreconnect.apple.com/v1/analyticsReports/${reportId}/instances?filter[granularity]=DAILY&limit=30`,
    );
    const instances = (await instancesRes.json()) as { data: { id: string; attributes: { processingDate: string } }[] };
    if (!instances.data.length) {
      // Apple hasn't generated the first instance yet — normal for ~24-48h after the request was created.
      return { total: 0, activeInstalls: null, history: [], status: 'pending' };
    }

    const rows: DailyPoint[] = [];
    for (const instance of instances.data) {
      const segRes = await this.appleFetch(
        `https://api.appstoreconnect.apple.com/v1/analyticsReportInstances/${instance.id}/segments`,
      );
      const seg = (await segRes.json()) as { data: { attributes: { url: string } }[] };
      let dayTotal = 0;
      for (const s of seg.data) {
        const fileRes = await fetch(s.attributes.url);
        if (!fileRes.ok) continue;
        let buf = Buffer.from(await fileRes.arrayBuffer());
        try {
          buf = gunzipSync(buf);
        } catch {
          // already uncompressed
        }
        const text = buf.toString('utf8');
        const lines = text.split('\n').filter((l) => l.trim());
        if (lines.length < 2) continue;
        const header = lines[0].split('\t');
        const countsIdx = header.indexOf('Counts');
        for (const line of lines.slice(1)) {
          const cols = line.split('\t');
          dayTotal += parseInt(cols[countsIdx], 10) || 0;
        }
      }
      rows.push({ date: instance.attributes.processingDate, installs: dayTotal });
    }
    rows.sort((a, b) => a.date.localeCompare(b.date));
    const total = rows.reduce((sum, r) => sum + r.installs, 0);
    return { total, activeInstalls: null, history: rows, status: 'ok' };
  }
}
