import type { ConfigService } from '@nestjs/config';
import {
  isLocalMailSink,
  realOutboundMessagesAllowed,
} from './outbound-messages.util';
import { mailConfig, resolveMailMode } from './mail.config';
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

  it('SMTP to a mail catcher on this machine (Mailpit) is allowed; any other host is not', () => {
    for (const h of ['127.0.0.1', 'localhost', '::1', '[::1]', '127.0.0.2']) {
      expect(isLocalMailSink(h)).toBe(true);
    }
    for (const h of [
      '',
      'smtp.zeptomail.com',
      '192.168.1.5',
      '127.0.0.1.evil.com',
      '10.0.0.1',
    ]) {
      expect(isLocalMailSink(h)).toBe(false);
    }
    const saved = { ...process.env };
    try {
      Object.assign(process.env, {
        NODE_ENV: 'development',
        MAIL_MODE: 'smtp',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: '1025',
      });
      delete process.env.ALLOW_REAL_OUTBOUND_MESSAGES;
      expect(mailConfig()).toMatchObject({
        mode: 'smtp',
        realSendingBlocked: false,
        port: 1025,
      });
      process.env.SMTP_HOST = 'smtp.zeptomail.com';
      expect(mailConfig()).toMatchObject({
        mode: 'log',
        realSendingBlocked: true,
      });
      Object.assign(process.env, { MAIL_MODE: 'acs', SMTP_HOST: '127.0.0.1' });
      expect(mailConfig()).toMatchObject({
        mode: 'log',
        realSendingBlocked: true,
      });
    } finally {
      process.env = saved;
    }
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
