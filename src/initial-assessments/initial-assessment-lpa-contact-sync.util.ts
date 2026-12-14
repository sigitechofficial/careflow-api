import { Prisma } from '@prisma/client';
import { aboutMeAnswerText } from './initial-assessment-about-me-sync.util';

/** Profile contact relationship for the IA "LPA name" / "LPA contact details" questions. */
export const LPA_RELATIONSHIP_CODE = 'POWER_OF_ATTORNEY';
export const LPA_NAME_FIELD_KEY = 'lpoaName';
export const LPA_CONTACT_FIELD_KEY = 'lpoaContactDetails';

export type LpaDetails = { name: string; contact: string; address: string };

export function fieldKeyOf(metadata: Prisma.JsonValue | null | undefined): string | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const v = (metadata as Record<string, unknown>).fieldKey;
  return typeof v === 'string' ? v : undefined;
}

/** The admin's LPA contact widget stores "Contact: …" / "Address: …" lines; older answers are free text. */
export function parseLpaContactText(text: string | null | undefined): { contact: string; address: string } {
  const raw = aboutMeAnswerText(text);
  if (!raw) return { contact: '', address: '' };
  const contact = /^Contact:\s*(.*)$/im.exec(raw)?.[1]?.trim();
  const address = /^Address:\s*(.*)$/im.exec(raw)?.[1]?.trim();
  if (contact === undefined && address === undefined) {
    return { contact: raw.replace(/\s*\r?\n\s*/g, ', '), address: '' };
  }
  return { contact: contact ?? '', address: address ?? '' };
}

export function splitContactName(name: string): { firstName: string; lastName: string | null } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] ?? '', lastName: null };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1]! };
}

type ContactRow = {
  firstName: string;
  lastName: string | null;
  phone: string | null;
  mobile: string | null;
  email: string | null;
  address: string | null;
};

const has = (v: string | null | undefined) => Boolean(v?.trim());

/**
 * What to write to the profile's Power of Attorney contact from the IA LPA answers. The profile is never
 * overwritten: an existing contact only gets its empty details filled; with no contact one is created
 * (when a name is given). The "contact" line is an email when it has an @, otherwise a phone number.
 */
export function lpaContactWrite(
  lpa: LpaDetails,
  existing: ContactRow | null,
): { create: Omit<ContactRow, 'mobile'> } | { update: Partial<ContactRow> } | null {
  const contact = lpa.contact.trim();
  const isEmail = contact.includes('@');
  const phone = !isEmail && contact ? contact : null;
  const email = isEmail ? contact : null;
  const address = lpa.address.trim() || null;
  if (!existing) {
    const { firstName, lastName } = splitContactName(lpa.name);
    if (!firstName) return null;
    return { create: { firstName, lastName, phone, email, address } };
  }
  const update: Partial<ContactRow> = {};
  if (!has(existing.lastName) && lpa.name.trim()) {
    const { lastName } = splitContactName(lpa.name);
    if (lastName && existing.firstName.trim() === splitContactName(lpa.name).firstName) update.lastName = lastName;
  }
  if (phone && !has(existing.phone) && !has(existing.mobile)) update.phone = phone;
  if (email && !has(existing.email)) update.email = email;
  if (address && !has(existing.address)) update.address = address;
  return Object.keys(update).length ? { update } : null;
}
