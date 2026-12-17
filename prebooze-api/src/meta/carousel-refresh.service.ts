import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma.service';
import { readFileSync } from 'fs';
import { homedir } from 'os';

interface CarouselCard {
  image: string;
  title: string;
  description: string;
  link: string;
}

@Injectable()
export class CarouselRefreshService {
  private readonly log = new Logger('CarouselRefresh');
  private readonly CAMPAIGN_ID = '52765871408290'; // Nagpur | Ticket Sales | CBO | 251026
  private readonly PAGE_ID = '547246195148944'; // Prebooze Facebook page
  private readonly CITY = 'nagpur';
  private readonly APP_LINK = 'https://prebooze.com/app';

  constructor(private prisma: PrismaService) {}

  private getMetaToken(): string {
    try {
      const path = `${homedir()}/.prebooze-meta-ads-token`;
      return readFileSync(path, 'utf-8').trim();
    } catch {
      throw new Error('Meta token not found at ~/.prebooze-meta-ads-token');
    }
  }

  private shuffle<T>(array: T[]): T[] {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  private formatEventDate(date: Date): string {
    return new Date(date).toLocaleDateString('en-IN', {
      month: 'short',
      day: 'numeric',
      weekday: 'short',
    });
  }

  @Cron('30 3 * * *') // Every day 3:30 AM UTC = 9 AM IST
  async refreshCarouselAds(): Promise<void> {
    try {
      this.log.log('Starting carousel refresh...');

      // 1. Fetch upcoming events for Nagpur — most real events are tied to
      // a registered venue and get their city from venue.city, not
      // privateCity (that field is only set for unlisted/TBA-venue events).
      // Matching on privateCity alone silently found 0 events despite
      // Nagpur having live, bookable events every week.
      const upcomingEvents = await this.prisma.event.findMany({
        where: {
          OR: [
            { privateCity: { equals: this.CITY, mode: 'insensitive' } },
            { venue: { city: { equals: this.CITY, mode: 'insensitive' } } },
          ],
          status: 'approved',
          date: {
            gte: new Date(),
          },
        },
        orderBy: { date: 'asc' },
        take: 20,
        select: {
          id: true,
          title: true,
          posterUrl: true,
          date: true,
        },
      });

      if (upcomingEvents.length === 0) {
        this.log.warn('No upcoming events found for Nagpur');
        return;
      }

      this.log.log(`Found ${upcomingEvents.length} upcoming events`);

      // 2. Build carousel cards — Meta's child_attachments field caps out
      // at 10 cards (real 400 hit here once Nagpur had 14 upcoming events),
      // so shuffle first and take the max instead of silently failing.
      const shuffled = this.shuffle(upcomingEvents).slice(0, 10);
      const carouselCards = shuffled.map((event) => {
        // Ensure image URL is accessible
        const imageUrl = event.posterUrl?.startsWith('http')
          ? event.posterUrl
          : event.posterUrl
            ? `https://api.prebooze.com/uploads/${event.posterUrl}`
            : 'https://via.placeholder.com/1200x628?text=Prebooze';

        return {
          image: imageUrl,
          title: event.title.substring(0, 90), // Meta limit ~90 chars
          description: `${this.formatEventDate(event.date)}`,
          link: this.APP_LINK,
        };
      });

      // 3. Create new ad with carousel (returns ad ID)
      const newAdId = await this.createCarouselAd(carouselCards);
      this.log.log(`Created new ad: ${newAdId}`);

      // 4. Pause previous ads (keep only latest)
      const adSets = await this.getAdSets();
      if (adSets.length > 0) {
        await this.pausePreviousAds(newAdId, adSets[0].id);
      }

      this.log.log('Carousel refresh completed successfully');
    } catch (error) {
      this.log.error(`Carousel refresh failed: ${(error as Error).message}`);
      throw error;
    }
  }

  private async createCarouselAd(cards: CarouselCard[]): Promise<string> {
    const token = this.getMetaToken();

    // Get ad set from campaign
    const adSets = await this.getAdSets();
    if (adSets.length === 0) {
      throw new Error('No ad sets found in campaign');
    }
    const adSetId = adSets[0].id;

    // Meta's real carousel-ad schema puts each card under link_data's
    // child_attachments — there is no "carousel" field on object_story_spec
    // (confirmed via the live 400: "The field carousel is not supported in
    // the field link_data of object_story_spec"). Each child_attachment is
    // its own link/image/name/description, same shape as a single link ad.
    const childAttachments = cards.map((card) => ({
      link: card.link,
      picture: card.image,
      name: card.title,
      description: card.description,
    }));

    // Create creative with carousel
    const creativePayload = {
      name: `Carousel_${new Date().toISOString().split('T')[0]}`,
      object_story_spec: {
        page_id: this.PAGE_ID,
        link_data: {
          message: 'Discover amazing events on Prebooze',
          link: this.APP_LINK,
          // caption must be a URL per Meta's Ads API (confirmed via a live
          // 400: "The link data caption field must be an URL") — it's the
          // displayed link, auto-derived from `link`'s domain, not free text.
          caption: this.APP_LINK,
          child_attachments: childAttachments,
          multi_share_end_card: false,
          call_to_action: {
            type: 'LEARN_MORE',
            value: { link: this.APP_LINK },
          },
        },
      },
    };

    // Create creative first
    const creativeRes = await fetch(`https://graph.facebook.com/v20.0/act_846431631873167/adcreatives`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...creativePayload,
        access_token: token,
      }),
    });

    if (!creativeRes.ok) {
      const error = await creativeRes.text();
      throw new Error(`Failed to create creative: ${creativeRes.status} ${error}`);
    }

    const creativeData = (await creativeRes.json()) as { id?: string };
    const creativeId = creativeData.id;

    if (!creativeId) {
      throw new Error('No creative ID returned');
    }

    this.log.log(`Created creative: ${creativeId}`);

    // Create ad with the creative
    const adPayload = {
      name: `Carousel_${new Date().toISOString().split('T')[0]}`,
      adset_id: adSetId,
      creative: {
        creative_id: creativeId,
      },
      status: 'ACTIVE',
    };

    const adRes = await fetch(`https://graph.facebook.com/v20.0/${adSetId}/ads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...adPayload,
        access_token: token,
      }),
    });

    if (!adRes.ok) {
      throw new Error(`Failed to create ad: ${adRes.status} ${await adRes.text()}`);
    }

    const adData = (await adRes.json()) as { id?: string };
    return adData.id || 'unknown';
  }

  private async getAdSets(): Promise<{ id: string; name: string }[]> {
    const token = this.getMetaToken();

    const response = await fetch(
      `https://graph.facebook.com/v20.0/${this.CAMPAIGN_ID}/adsets?fields=id,name&access_token=${token}`,
    );

    if (!response.ok) {
      throw new Error(`Failed to fetch ad sets: ${response.status}`);
    }

    const data = (await response.json()) as { data?: { id: string; name: string }[] };
    return data.data || [];
  }

  private async pausePreviousAds(latestAdId: string, adSetId: string): Promise<void> {
    const token = this.getMetaToken();

    // Get all ads in ad set
    const response = await fetch(
      `https://graph.facebook.com/v20.0/${adSetId}/ads?fields=id,name&access_token=${token}`,
    );

    if (!response.ok) {
      this.log.warn(`Failed to fetch previous ads: ${response.status}`);
      return;
    }

    const data = (await response.json()) as { data?: { id: string; name: string }[] };
    const ads = data.data || [];

    // Pause all previous carousel ads except latest
    for (const ad of ads) {
      if (ad.id !== latestAdId && ad.name?.startsWith('Carousel_')) {
        await fetch(`https://graph.facebook.com/v20.0/${ad.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'PAUSED', access_token: token }),
        });
        this.log.log(`Paused previous ad: ${ad.id}`);
      }
    }
  }
}
