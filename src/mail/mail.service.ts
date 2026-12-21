import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MessageDeliveryService } from '../message-delivery/message-delivery.service';
import { MessageHeldError } from '../message-delivery/message-held.error';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { EmailClient, type EmailMessage } from '@azure/communication-email';
import {
  ClientSecretCredential,
  DefaultAzureCredential,
  type TokenCredential,
} from '@azure/identity';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';

import { inlineImagesFor } from './inline-email-images';
export type MailAttachment = {
  filename: string;
  content: string | Buffer;
  contentType?: string;
  /** Set for an image shown inside the email (the HTML refers to it as src="cid:<contentId>"). */
  contentId?: string;
};

export type SendMailInput = {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: MailAttachment[];
  /** Leave out the MAIL_BCC copy (emails carrying a login or password-reset link). */
  skipBcc?: boolean;
  /** Never write the text to the log in MAIL_MODE=log (emails carrying a sign-in code). */
  secretBody?: boolean;
  /**
   * What kind of email this is (message-kinds.ts), so Administration › Message delivery can switch it off or limit
   * who gets it. Leave it out for "Other emails".
   */
  kind?: string;
};

/** Resolved by send(): MAIL_BCC addresses not already in `to`. */
type OutgoingMail = SendMailInput & { bcc: string[] };

/** How long to wait for Azure's final status after it accepted an email. */
const ACS_STATUS_WAIT_MS = 30_000;

export type MailSendMode = 'acs' | 'api' | 'smtp' | 'log';

type ParsedFrom = { address: string; name?: string };

function parseFromHeader(from: string): ParsedFrom {
  const trimmed = from.trim();
  const angled = trimmed.match(/^(.*)<([^>]+)>$/);
  if (angled) {
    const name = angled[1].trim().replace(/^["']|["']$/g, '');
    const address = angled[2].trim();
    return name ? { address, name } : { address };
  }
  return { address: trimmed };
}

function normalizeApiAuthHeader(token: string): string {
  const t = token.trim();
  if (/^zoho-enczapikey\s+/i.test(t)) return t;
  return `Zoho-enczapikey ${t}`;
}

function toBase64(content: string | Buffer): string {
  if (Buffer.isBuffer(content)) return content.toString('base64');
  return Buffer.from(content, 'utf8').toString('base64');
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;
  private acsClient: EmailClient | null = null;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly delivery?: MessageDeliveryService,
  ) {
    if (this.config.get<boolean>('mail.realSendingBlocked')) {
      this.logger.warn(
        `MAIL_MODE=${this.config.get<string>('mail.requestedMode')} ignored: real email is blocked on this server (outside production, or ALLOW_REAL_OUTBOUND_MESSAGES=false), so emails are written to the log.`,
      );
    }
  }

  isConfigured(): boolean {
    const mode = this.config.get<MailSendMode>('mail.mode', 'log');
    if (mode === 'log') return true;
    if (mode === 'acs')
      return Boolean(this.config.get<string>('mail.acsEndpoint'));
    if (mode === 'api')
      return Boolean(this.config.get<string>('mail.apiToken'));
    return Boolean(this.config.get<string>('mail.host'));
  }

  private getTransporter(): Transporter {
    if (this.transporter) return this.transporter;
    const host = this.config.get<string>('mail.host', '');
    if (!host) {
      throw new ServiceUnavailableException(
        'Email is not configured. Set MAIL_MODE=api with MAIL_API_TOKEN, or SMTP_HOST, or MAIL_MODE=log.',
      );
    }
    const options: SMTPTransport.Options = {
      host,
      port: this.config.get<number>('mail.port', 587),
      secure: this.config.get<boolean>('mail.secure', false),
    };
    const user = this.config.get<string | undefined>('mail.user');
    const pass = this.config.get<string | undefined>('mail.pass');
    if (user && pass) {
      options.auth = { user, pass };
    }
    this.transporter = nodemailer.createTransport(options);
    return this.transporter;
  }

  private async sendViaApi(
    input: OutgoingMail,
  ): Promise<{ messageId: string }> {
    const apiUrl = this.config.get<string>(
      'mail.apiUrl',
      'https://api.zeptomail.com/v1.1/email',
    );
    const token = this.config.get<string>('mail.apiToken', '');
    if (!token) {
      throw new ServiceUnavailableException(
        'Email API is not configured. Set MAIL_API_TOKEN (ZeptoMail Send Mail Token).',
      );
    }

    const from = parseFromHeader(this.requireFrom());
    const recipients = (Array.isArray(input.to) ? input.to : [input.to])
      .map((addr) => addr.trim())
      .filter(Boolean);

    const body: Record<string, unknown> = {
      from: from.name
        ? { address: from.address, name: from.name }
        : { address: from.address },
      to: recipients.map((address) => ({
        email_address: { address },
      })),
      ...(input.bcc.length
        ? { bcc: input.bcc.map((address) => ({ email_address: { address } })) }
        : {}),
      subject: input.subject,
      htmlbody: input.html ?? `<pre>${escapeHtml(input.text)}</pre>`,
      textbody: input.text,
    };

    const files = (input.attachments ?? []).filter((a) => !a.contentId);
    const inlineImages = (input.attachments ?? []).filter((a) => a.contentId);
    if (files.length) {
      body.attachments = files.map((a) => ({
        name: a.filename,
        content: toBase64(a.content),
        mime_type: a.contentType ?? 'application/octet-stream',
      }));
    }
    if (inlineImages.length) {
      body.inline_images = inlineImages.map((a) => ({
        cid: a.contentId,
        content: toBase64(a.content),
        mime_type: a.contentType ?? 'application/octet-stream',
      }));
    }

    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: normalizeApiAuthHeader(token),
      },
      body: JSON.stringify(body),
    });

    const raw = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errObj =
        parsed && typeof parsed.error === 'object' && parsed.error
          ? (parsed.error as Record<string, unknown>)
          : null;
      const message =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof parsed?.message === 'string' && parsed.message) ||
        raw.slice(0, 300) ||
        `ZeptoMail API error HTTP ${res.status}`;
      this.logger.warn(`ZeptoMail API send failed (${res.status}): ${message}`);
      throw new ServiceUnavailableException(message);
    }

    const data =
      parsed && typeof parsed.data === 'object' && parsed.data
        ? (parsed.data as Record<string, unknown>)
        : parsed;
    const messageId =
      (data &&
      typeof data === 'object' &&
      typeof (data as { request_id?: unknown }).request_id === 'string'
        ? (data as { request_id: string }).request_id
        : null) ||
      (typeof parsed?.request_id === 'string' ? parsed.request_id : null) ||
      `zepto-${Date.now()}`;

    return { messageId };
  }

  /**
   * Azure Communication Services Email via Microsoft Entra ID (DefaultAzureCredential):
   * managed identity on Azure (AZURE_CLIENT_ID selects the user-assigned one), `az login`
   * on a developer machine. When ACS_TENANT_ID, ACS_CLIENT_ID and ACS_CLIENT_SECRET are all
   * set, that Entra app is used instead (a server with no managed identity, e.g. the VPS).
   * The sender must be a MailFrom address on a domain linked to the ACS resource; ACS
   * ignores a display name in MAIL_FROM.
   */
  private async sendViaAcs(
    input: OutgoingMail,
  ): Promise<{ messageId: string }> {
    const endpoint = this.config.get<string>('mail.acsEndpoint', '');
    if (!endpoint) {
      throw new ServiceUnavailableException(
        'Azure email is not configured. Set ACS_ENDPOINT (e.g. https://<name>.uk.communication.azure.com).',
      );
    }
    this.acsClient ??= new EmailClient(endpoint, this.acsCredential());

    const from = parseFromHeader(this.requireFrom());
    const recipients = (Array.isArray(input.to) ? input.to : [input.to])
      .map((address) => address.trim())
      .filter(Boolean);

    const message: EmailMessage = {
      senderAddress: from.address,
      content: {
        subject: input.subject,
        plainText: input.text,
        html: input.html ?? `<pre>${escapeHtml(input.text)}</pre>`,
      },
      recipients: {
        to: recipients.map((address) => ({ address })),
        ...(input.bcc.length
          ? { bcc: input.bcc.map((address) => ({ address })) }
          : {}),
      },
      attachments: input.attachments?.map((a) => ({
        name: a.filename,
        contentType: a.contentType ?? 'application/octet-stream',
        contentInBase64: toBase64(a.content),
        ...(a.contentId ? { contentId: a.contentId } : {}),
      })),
    };

    // Our own operation id, so an email Azure has accepted can be named even when its final status never comes.
    const operationId = randomUUID();
    const poller = await this.acsClient.beginSend(message, { operationId });
    const done = poller.pollUntilDone();
    // Polling can hang after Azure has accepted (and delivered) the email: then callers would never record it as
    // sent. Wait a while, then count it as sent (Azure took it), stop polling and say so in the log.
    done.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ACS_STATUS_WAIT_MS);
    });
    const result = await Promise.race([done, timedOut]).finally(() =>
      clearTimeout(timer),
    );
    if (!result) {
      poller.stopPolling();
      this.logger.warn(
        `Azure email ${operationId} was accepted but gave no final status within ${ACS_STATUS_WAIT_MS / 1000}s; counted as sent`,
      );
      return { messageId: operationId };
    }
    if (result.status !== 'Succeeded') {
      const reason = result.error?.message ?? result.status;
      this.logger.warn(
        `Azure email send ${result.id} did not succeed: ${reason}`,
      );
      throw new ServiceUnavailableException(
        `Email could not be sent (${reason})`,
      );
    }
    return { messageId: result.id };
  }

  private acsCredential(): TokenCredential {
    const tenantId = this.config.get<string>('mail.acsTenantId');
    const clientId = this.config.get<string>('mail.acsClientId');
    const clientSecret = this.config.get<string>('mail.acsClientSecret');
    if (tenantId && clientId && clientSecret) {
      return new ClientSecretCredential(tenantId, clientId, clientSecret);
    }
    return new DefaultAzureCredential();
  }

  /** Sender from MAIL_FROM only — never a hard-coded address. */
  private requireFrom(): string {
    const from = (this.config.get<string>('mail.from') ?? '').trim();
    if (!from) {
      throw new ServiceUnavailableException(
        'Email sender is not configured. Set MAIL_FROM (e.g. "Allfor Care <noreply@allforcare.co.uk>").',
      );
    }
    return from;
  }

  /**
   * Sends an email, after Administration › Message delivery: recipients that are held back are left out (and the
   * email goes to the held-emails inbox for them, when one is set). When nobody is left it throws MessageHeldError,
   * so whoever sent it can tell staff it didn't go. Every recipient's outcome is written to the delivery log.
   */
  async send(
    input: SendMailInput,
  ): Promise<{ messageId: string; mode: MailSendMode }> {
    if (!this.delivery) return this.deliver(input);
    const toList = (Array.isArray(input.to) ? input.to : [input.to]).filter(
      Boolean,
    );
    const decision = await this.delivery.decide('EMAIL', input.kind, toList);
    const held = this.delivery.heldRows(decision);
    let result: { messageId: string; mode: MailSendMode } | null = null;
    if (decision.allowed.length) {
      try {
        result = await this.deliver({ ...input, to: decision.allowed });
      } catch (err) {
        await this.delivery.record(
          'EMAIL',
          decision.kind,
          decision.allowed.map((recipient) => ({
            recipient,
            outcome: 'FAILED' as const,
            reason: (err as Error).message,
          })),
          input.subject,
        );
        throw err;
      }
      await this.delivery.record(
        'EMAIL',
        decision.kind,
        decision.allowed.map((recipient) => ({
          recipient,
          outcome: 'SENT' as const,
        })),
        input.subject,
      );
    }
    if (held.length && decision.heldEmailsTo) {
      // Testing: the held recipients' copy goes to the held-emails inbox, never a login link to a MAIL_BCC copy.
      const redirected = await this.deliver({
        ...input,
        to: decision.heldEmailsTo,
        subject: `[Held – for ${held.map((h) => h.recipient).join(', ')}] ${input.subject}`,
        skipBcc: true,
      }).catch((err: Error) => {
        this.logger.warn(
          `Held email could not be sent to the held-emails inbox: ${err.message}`,
        );
        return null;
      });
      await this.delivery.record(
        'EMAIL',
        decision.kind,
        held.map((h) => ({
          ...h,
          outcome: redirected ? ('REDIRECTED' as const) : ('HELD' as const),
        })),
        input.subject,
      );
      result ??= redirected;
    } else {
      await this.delivery.record('EMAIL', decision.kind, held, input.subject);
    }
    if (result) return result;
    throw new MessageHeldError(decision.held[0]?.reason ?? 'NOT_ALLOWED');
  }

  private async deliver(
    rawInput: SendMailInput,
  ): Promise<{ messageId: string; mode: MailSendMode }> {
    // Bundled images the HTML refers to (src="cid:…") travel inside the email, so they show in every inbox.
    const inline = inlineImagesFor(rawInput.html).filter(
      (img) =>
        !(rawInput.attachments ?? []).some(
          (a) => a.contentId === img.contentId,
        ),
    );
    let input: SendMailInput = inline.length
      ? {
          ...rawInput,
          attachments: [...(rawInput.attachments ?? []), ...inline],
        }
      : rawInput;
    const mode = this.config.get<MailSendMode>('mail.mode', 'log');
    const redirectTo = this.config.get<string | undefined>('mail.redirectTo');
    if (redirectTo) {
      const original = (Array.isArray(input.to) ? input.to : [input.to]).join(
        ', ',
      );
      // MAIL_REDIRECT_TO may list several inboxes, comma-separated.
      const redirectList = redirectTo
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean);
      input = {
        ...input,
        to: redirectList,
        subject: `[to: ${original}] ${input.subject}`,
      };
    }
    const toList = Array.isArray(input.to) ? input.to : [input.to];
    const to = toList.join(', ');
    // MAIL_BCC: a silent copy of every email, except ones that opt out (login links) and
    // except when MAIL_REDIRECT_TO keeps a laptop's mail in one inbox.
    const inTo = new Set(toList.map((a) => a.trim().toLowerCase()));
    const bcc =
      input.skipBcc || redirectTo
        ? []
        : (this.config.get<string[]>('mail.bcc') ?? []).filter(
            (a) => !inTo.has(a.toLowerCase()),
          );
    const mail: OutgoingMail = { ...input, bcc };

    if (mode === 'log') {
      this.logger.log(
        `[MAIL log] to=${to}${bcc.length ? ` bcc=${bcc.join(', ')}` : ''} subject=${input.subject} attachments=${input.attachments?.length ?? 0}`,
      );
      if (input.text && !input.secretBody) this.logger.debug(input.text.slice(0, 500));
      return { messageId: `log-${Date.now()}`, mode: 'log' };
    }

    if (mode === 'acs') {
      const result = await this.sendViaAcs(mail);
      return { messageId: result.messageId, mode: 'acs' };
    }

    if (mode === 'api') {
      const result = await this.sendViaApi(mail);
      return { messageId: result.messageId, mode: 'api' };
    }

    const info = await this.getTransporter().sendMail({
      from: this.requireFrom(),
      to,
      ...(bcc.length ? { bcc } : {}),
      subject: input.subject,
      text: input.text,
      html: input.html,
      attachments: input.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
        ...(a.contentId ? { cid: a.contentId } : {}),
      })),
    });
    return { messageId: String(info.messageId ?? ''), mode: 'smtp' };
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
