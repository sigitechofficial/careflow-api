import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  NATIONAL_INSURANCE_FORMAT_MESSAGE,
  formatNationalInsuranceNo,
  isValidNationalInsuranceNo,
  normaliseNationalInsuranceNo,
} from './national-insurance.util';

export type NationalInsuranceDuplicateMode = 'WARN' | 'REFUSE';

export type NationalInsuranceMatch = {
  employeeId: string;
  name: string;
  employeeNumber: string | null;
  isActive: boolean;
};

export type NationalInsuranceCheck = {
  nationalInsuranceNo: string | null;
  mode: NationalInsuranceDuplicateMode;
  matches: NationalInsuranceMatch[];
};

type Db = PrismaService | Prisma.TransactionClient;

/**
 * W-3: a National Insurance number belongs to one person. Care policies › "Duplicate National
 * Insurance numbers" (EMPLOYEE_DUPLICATE_NI) decides whether another staff record with the same
 * number is refused or needs the office to confirm.
 */
@Injectable()
export class NationalInsuranceCheckService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: CarePolicyService,
  ) {}

  mode(): Promise<NationalInsuranceDuplicateMode> {
    return this.policies.value<NationalInsuranceDuplicateMode>(
      'EMPLOYEE_DUPLICATE_NI',
    );
  }

  /** Other live staff records holding this number (deleted records are not counted). */
  async matches(
    nationalInsuranceNo: string,
    excludeEmployeeId: string | null,
    db: Db = this.prisma,
  ): Promise<NationalInsuranceMatch[]> {
    const rows = await db.employeeEmployment.findMany({
      where: {
        nationalInsuranceNo: {
          equals: nationalInsuranceNo,
          mode: 'insensitive',
        },
        deletedAt: null,
        employee: { deletedAt: null },
        ...(excludeEmployeeId
          ? { employeeId: { not: excludeEmployeeId } }
          : {}),
      },
      select: {
        employeeId: true,
        employeeNumber: true,
        employee: {
          select: {
            isActive: true,
            personalDetail: { select: { firstName: true, lastName: true } },
          },
        },
      },
      take: 10,
    });
    return rows.map((r) => ({
      employeeId: r.employeeId,
      name:
        [
          r.employee.personalDetail?.firstName,
          r.employee.personalDetail?.lastName,
        ]
          .filter(Boolean)
          .join(' ')
          .trim() || 'Unnamed staff member',
      employeeNumber: r.employeeNumber ?? null,
      isActive: r.employee.isActive,
    }));
  }

  /** What the admin shows before saving: the stored form, the setting and any other holder. */
  async check(
    raw: string | null | undefined,
    excludeEmployeeId: string | null,
  ): Promise<NationalInsuranceCheck> {
    const nationalInsuranceNo = normaliseNationalInsuranceNo(raw);
    const mode = await this.mode();
    if (!nationalInsuranceNo)
      return { nationalInsuranceNo: null, mode, matches: [] };
    if (!isValidNationalInsuranceNo(nationalInsuranceNo)) {
      throw new BadRequestException({
        code: 'NATIONAL_INSURANCE_FORMAT',
        message: NATIONAL_INSURANCE_FORMAT_MESSAGE,
        field: 'nationalInsuranceNo',
      });
    }
    return {
      nationalInsuranceNo,
      mode,
      matches: await this.matches(nationalInsuranceNo, excludeEmployeeId),
    };
  }

  /**
   * Refuses (409 DUPLICATE_NATIONAL_INSURANCE) when another record holds the number, unless the
   * setting is "warn" and the office confirmed. Returns the stored form.
   */
  async assertAvailable(
    raw: string | null | undefined,
    excludeEmployeeId: string | null,
    opts: { confirmed?: boolean; db?: Db } = {},
  ): Promise<string | null> {
    const nationalInsuranceNo = normaliseNationalInsuranceNo(raw);
    if (!nationalInsuranceNo) return null;
    if (!isValidNationalInsuranceNo(nationalInsuranceNo)) {
      throw new BadRequestException({
        code: 'NATIONAL_INSURANCE_FORMAT',
        message: NATIONAL_INSURANCE_FORMAT_MESSAGE,
        field: 'nationalInsuranceNo',
      });
    }
    const matches = await this.matches(
      nationalInsuranceNo,
      excludeEmployeeId,
      opts.db,
    );
    if (!matches.length) return nationalInsuranceNo;
    const mode = await this.mode();
    if (mode === 'WARN' && opts.confirmed) return nationalInsuranceNo;
    const who = matches
      .map((m) =>
        m.employeeNumber ? `${m.name} (${m.employeeNumber})` : m.name,
      )
      .join(', ');
    throw new ConflictException({
      code: 'DUPLICATE_NATIONAL_INSURANCE',
      message:
        mode === 'REFUSE'
          ? `National Insurance number ${formatNationalInsuranceNo(nationalInsuranceNo)} is already used by ${who}. Each NI number can be on one staff record only (Care policies › Duplicate National Insurance numbers).`
          : `National Insurance number ${formatNationalInsuranceNo(nationalInsuranceNo)} is already used by ${who}. Check it is not the same person, then confirm to save.`,
      field: 'nationalInsuranceNo',
      mode,
      matches,
    });
  }
}
