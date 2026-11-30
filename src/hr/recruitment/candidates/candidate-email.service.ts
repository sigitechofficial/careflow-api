import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { MailService } from '../../../mail/mail.service';
import { CompanyProfileService } from '../../../company-profile/company-profile.service';
import { CandidateCheckType } from '@prisma/client';
import { parseReferees } from '../utils/candidate-referees.util';
import {
  buildChecksEmail,
  buildOfferEmail,
  buildRefereeRequestEmail,
  buildRejectionEmail,
  buildWelcomeEmail,
  type ChecksEmailItem,
  type RejectionPoint,
} from './candidate-email.util';

type Result = { sent: boolean; reason?: string };

const CHECKS_EMAIL_ORDER: ChecksEmailItem[] = [
  'PROOF_OF_ID',
  'RIGHT_TO_WORK',
  'DBS',
  'REFERENCES',
  'HEALTH_DECLARATION',
  'OVERSEAS_POLICE_CHECK',
  'DRIVING',
  'QUALIFICATIONS',
];

/**
 * Emails the candidate their conditional offer, what we need for the checks once they accept,
 * or that they were not successful. Never throws.
 * Like every recruitment email, a hidden copy goes to the MAIL_BCC addresses (the office).
 */
@Injectable()
export class CandidateEmailService {
  private readonly logger = new Logger(CandidateEmailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly company: CompanyProfileService,
  ) {}

  /** In the background, so saving stays quick (email can take a few seconds). */
  sendOfferInBackground(candidateId: string, kind: 'OFFER' | 'UPDATE') {
    void this.sendOffer(candidateId, kind);
  }

  sendRejectionInBackground(candidateId: string, point: RejectionPoint) {
    void this.sendRejection(candidateId, point);
  }

  async sendOffer(candidateId: string, kind: 'OFFER' | 'UPDATE'): Promise<Result> {
    try {
      const c = await this.load(candidateId);
      if (!c) return { sent: false, reason: 'Candidate not found' };
      if (!c.email) return { sent: false, reason: 'The candidate has no email address' };
      const message = buildOfferEmail({
        ...(await this.base(c.firstName, c.vacancy.title)),
        kind,
        startDate: c.offerStartDate,
        hoursPerWeek: c.offerHoursPerWeek,
        payRate: c.offerPayRate,
      });
      await this.mail.send({ to: c.email, ...message });
      await this.prisma.candidate.update({ where: { id: candidateId }, data: { offerEmailedAt: new Date() } });
      return { sent: true };
    } catch (err) {
      this.logger.warn(`Candidate ${candidateId}: offer email failed (${err instanceof Error ? err.message : 'error'})`);
      return { sent: false, reason: 'The email could not be sent' };
    }
  }

  sendChecksInBackground(candidateId: string) {
    void this.sendChecks(candidateId);
  }

  /** After the offer is accepted: what the candidate needs to send or bring for their checks. */
  async sendChecks(candidateId: string): Promise<Result> {
    try {
      const c = await this.load(candidateId);
      if (!c) return { sent: false, reason: 'Candidate not found' };
      if (!c.email) return { sent: false, reason: 'The candidate has no email address' };
      const needed = new Set<string>(
        c.checks.filter((k) => k.required || k.type === CandidateCheckType.QUALIFICATIONS).map((k) => k.type),
      );
      const items = CHECKS_EMAIL_ORDER.filter((item) =>
        item === 'REFERENCES'
          ? needed.has(CandidateCheckType.REFERENCE_1) || needed.has(CandidateCheckType.REFERENCE_2)
          : needed.has(item),
      );
      const message = buildChecksEmail({
        ...(await this.base(c.firstName, c.vacancy.title)),
        startDate: c.offerStartDate,
        items,
        refereeNames: parseReferees(c.referees).map((r) => r.name),
      });
      await this.mail.send({ to: c.email, ...message });
      return { sent: true };
    } catch (err) {
      this.logger.warn(`Candidate ${candidateId}: checks email failed (${err instanceof Error ? err.message : 'error'})`);
      return { sent: false, reason: 'The email could not be sent' };
    }
  }

  sendWelcomeInBackground(candidateId: string, message: string | null) {
    void this.sendWelcome(candidateId, message);
  }

  /** Cleared to start: welcome email with the start date. */
  async sendWelcome(candidateId: string, message: string | null): Promise<Result> {
    try {
      const c = await this.load(candidateId);
      if (!c) return { sent: false, reason: 'Candidate not found' };
      if (!c.email) return { sent: false, reason: 'The candidate has no email address' };
      const email = buildWelcomeEmail({
        ...(await this.base(c.firstName, c.vacancy.title)),
        startDate: c.offerStartDate,
        hoursPerWeek: c.offerHoursPerWeek,
        message,
      });
      await this.mail.send({ to: c.email, ...email });
      return { sent: true };
    } catch (err) {
      this.logger.warn(`Candidate ${candidateId}: welcome email failed (${err instanceof Error ? err.message : 'error'})`);
      return { sent: false, reason: 'The email could not be sent' };
    }
  }

  /** Asks a referee for a reference. Waits for the result, so staff know whether it went. */
  async sendRefereeRequest(
    candidateId: string,
    referee: { name: string; email: string; relationship: string | null },
  ): Promise<Result> {
    try {
      const c = await this.load(candidateId);
      if (!c) return { sent: false, reason: 'Candidate not found' };
      const message = buildRefereeRequestEmail({
        ...(await this.base(c.firstName, c.vacancy.title)),
        refereeName: referee.name,
        candidateFullName: `${c.firstName} ${c.lastName}`.trim(),
        relationship: referee.relationship,
      });
      await this.mail.send({ to: referee.email, ...message });
      return { sent: true };
    } catch (err) {
      this.logger.warn(`Candidate ${candidateId}: reference request failed (${err instanceof Error ? err.message : 'error'})`);
      return { sent: false, reason: 'The email could not be sent' };
    }
  }

  async sendRejection(candidateId: string, point: RejectionPoint): Promise<Result> {
    try {
      const c = await this.load(candidateId);
      if (!c) return { sent: false, reason: 'Candidate not found' };
      if (!c.email) return { sent: false, reason: 'The candidate has no email address' };
      const message = buildRejectionEmail({ ...(await this.base(c.firstName, c.vacancy.title)), point });
      await this.mail.send({ to: c.email, ...message });
      await this.prisma.candidate.update({ where: { id: candidateId }, data: { rejectionEmailedAt: new Date() } });
      return { sent: true };
    } catch (err) {
      this.logger.warn(`Candidate ${candidateId}: rejection email failed (${err instanceof Error ? err.message : 'error'})`);
      return { sent: false, reason: 'The email could not be sent' };
    }
  }

  private async load(candidateId: string) {
    const c = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
      select: {
        firstName: true,
        lastName: true,
        email: true,
        offerStartDate: true,
        offerHoursPerWeek: true,
        offerPayRate: true,
        referees: true,
        checks: { select: { type: true, required: true } },
        vacancy: { select: { title: true } },
      },
    });
    return c ? { ...c, email: c.email?.trim() || null } : null;
  }

  private async base(firstName: string, jobTitle: string) {
    const brand = (await this.company.getBranding()).data;
    return {
      candidateFirstName: firstName,
      jobTitle,
      organisation: brand.displayName || brand.companyName || 'Our team',
      organisationEmail: brand.email || null,
      organisationPhone: brand.phoneNumber || null,
    };
  }
}
