import type { AccountEmailBranding } from '../../account-emails/account-email-branding';
import type { BuiltEmail } from '../../account-emails/staff-account-emails.content';
import {
  emailBold,
  html,
  plainTextEmail,
  renderBrandedEmail,
  type SafeHtml,
} from '../../account-emails/branded-email-layout.util';

type SecurityEmail = {
  firstName: string | null;
  email: string;
  branding: AccountEmailBranding;
};

/** SEC-1 emails about someone's own sign-in. None has a link, so a copy of one cannot be used to catch a password. */
function build(
  input: SecurityEmail,
  content: { subject: string; title: string; preheader: string; intro: string; help: string; why: string; extra?: { html: SafeHtml; text: string } },
): BuiltEmail {
  const b = input.branding;
  const greeting = input.firstName?.trim() ? `Hi ${input.firstName.trim()},` : 'Hi,';
  const legal = [b.legalLine, [b.addressLine, b.website].filter(Boolean).join(' · ')].filter(Boolean) as string[];
  return {
    subject: content.subject,
    preheader: content.preheader,
    html: renderBrandedEmail({
      organisation: b.organisation,
      logoUrl: b.logoUrl,
      kicker: 'CareFlow',
      preheader: content.preheader,
      title: content.title,
      subtitle: greeting,
      intro: content.intro,
      button: null,
      details: null,
      extra: content.extra?.html ?? null,
      help: content.help,
      signOff: b.organisation,
      footer: { why: content.why, legalLine: b.legalLine, addressLine: b.addressLine, website: b.website },
    }),
    text: plainTextEmail([
      greeting,
      content.intro,
      content.extra?.text ?? null,
      content.help,
      b.organisation,
      ['--', `${content.why} Account emails are always sent.`, ...legal],
    ]),
  };
}

export function buildAccountLockedEmail(
  input: SecurityEmail & { failedCount: number; lockedAt: string; unlocksAt: string },
): BuiltEmail {
  return build(input, {
    subject: 'Your CareFlow account is locked',
    title: 'Your account is locked',
    preheader: `Locked at ${input.lockedAt} after ${input.failedCount} failed sign-ins.`,
    intro: `Your CareFlow account was locked at ${input.lockedAt} after ${input.failedCount} failed sign-ins. It unlocks by itself at ${input.unlocksAt}, or another office user can unlock it sooner.`,
    help: 'If this wasn’t you, tell your manager.',
    why: `You’re getting this because someone tried to sign in as ${input.email}.`,
  });
}

/** The code is only ever in this email: never in the subject (which is kept in the delivery log). */
export function buildSignInCodeEmail(input: SecurityEmail & { code: string; minutes: number }): BuiltEmail {
  return build(input, {
    subject: 'Your CareFlow sign-in code',
    title: 'Your sign-in code',
    preheader: `Enter it on the sign-in page. It works for ${input.minutes} minutes.`,
    intro: `Enter this code on the CareFlow sign-in page. It works once, for ${input.minutes} minutes.`,
    extra: {
      html: html`<p style="margin:0 0 20px;font-size:30px;line-height:38px;letter-spacing:6px;">${emailBold(input.code)}</p>`,
      text: input.code,
    },
    help: 'Never share this code: nobody from CareFlow or your office will ask for it. If you weren’t signing in, someone knows your password. Change it and tell your manager.',
    why: `You’re getting this because someone entered the password for ${input.email}.`,
  });
}

export function buildTwoStepResetEmail(input: SecurityEmail): BuiltEmail {
  return build(input, {
    subject: 'Your two-step sign-in was reset',
    title: 'Two-step sign-in was reset',
    preheader: 'Your authenticator app and recovery codes no longer work.',
    intro: 'Your two-step sign-in for CareFlow was reset. Your old authenticator app and recovery codes no longer work. You can set it up again the next time you sign in.',
    help: 'If you didn’t ask for this, tell your manager straight away.',
    why: `You’re getting this because two-step sign-in was reset for ${input.email}.`,
  });
}
