import type { ConfigService } from '@nestjs/config';
import { realOutboundMessagesAllowed } from './outbound-messages.util';
import { resolveMailMode } from './mail.config';
import { TextMessageService } from '../text-messages/text-message.service';

describe('no real email or texts outside production (D33)', () => {
  it('only production, or an explicit allow, sends for real', () => {
    expect(realOutboundMessagesAllowed({ NODE_ENV: 'production' })).toBe(true);
    // A staging container built from the production image is made safe explicitly.
    expect(
      realOutboundMessagesAllowed({
        NODE_ENV: 'production',
        ALLOW_REAL_OUTBOUND_MESSAGES: 'false',
      }),
    ).toBe(false);
    expect(realOutboundMessagesAllowed({ NODE_ENV: 'development' })).toBe(
      false,
    );
    expect(realOutboundMessagesAllowed({})).toBe(false);
    expect(
      realOutboundMessagesAllowed({
        NODE_ENV: 'development',
        ALLOW_REAL_OUTBOUND_MESSAGES: 'true',
      }),
    ).toBe(true);
    expect(
      realOutboundMessagesAllowed({
        NODE_ENV: 'test',
        ALLOW_REAL_OUTBOUND_MESSAGES: 'yes',
      }),
    ).toBe(false);
    // The requested mode is still worked out as before (env validation uses it).
    expect(resolveMailMode({ MAIL_MODE: 'acs' })).toBe('acs');
  });

  it('a live text provider falls back to the log unless allowed', () => {
    const provider = { name: 'x', supportsReplies: false, send: jest.fn() };
    const cfg = (allow?: string) =>
      ({
        get: (k: string) =>
          k === 'TEXT_MESSAGE_MODE'
            ? 'live'
            : k === 'NODE_ENV'
              ? 'development'
              : k === 'ALLOW_REAL_OUTBOUND_MESSAGES'
                ? allow
                : undefined,
      }) as unknown as ConfigService;
    expect(new TextMessageService(cfg(), provider).mode).toBe('log');
    expect(new TextMessageService(cfg('true'), provider).mode).toBe('live');
  });
});
