import { createHmac } from 'node:crypto';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { db } from '@db';

export interface NovuSubscriberCredentials {
  subscriberId: string;
  subscriberHash: string | null;
}

@Injectable()
export class NovuSubscriberService {
  async getCredentials({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<NovuSubscriberCredentials> {
    const member = await db.member.findFirst({
      where: { userId, organizationId, isActive: true, deactivated: false },
      select: { id: true },
    });
    if (!member) {
      throw new ForbiddenException(
        'User is not an active member of this organization',
      );
    }

    // Same id the notifier services trigger workflows for.
    const subscriberId = `${userId}-${organizationId}`;

    // Novu signs Inbox sessions with the environment's secret key (NOVU_API_KEY).
    // Without it there is no Novu backend to authenticate against.
    const secretKey = process.env.NOVU_API_KEY;
    if (!secretKey) {
      return { subscriberId, subscriberHash: null };
    }

    const subscriberHash = createHmac('sha256', secretKey)
      .update(subscriberId)
      .digest('hex');
    return { subscriberId, subscriberHash };
  }
}
