/**
 * W-3 read-only report: National Insurance numbers held by more than one live staff record.
 * Nothing is changed. NI numbers are not printed in full (last 3 characters only); the office
 * opens each record and decides whether it is the same person (for example a re-hire).
 *
 *   npx ts-node prisma/scripts/report-duplicate-national-insurance.ts
 */
import { PrismaClient } from '@prisma/client';
import { normaliseNationalInsuranceNo } from '../../src/employee-employment/national-insurance.util';

async function main() {
  const prisma = new PrismaClient();
  try {
    const rows = await prisma.employeeEmployment.findMany({
      where: {
        nationalInsuranceNo: { not: null },
        deletedAt: null,
        employee: { deletedAt: null },
      },
      select: {
        employeeId: true,
        employeeNumber: true,
        nationalInsuranceNo: true,
        employee: {
          select: {
            isActive: true,
            personalDetail: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
    const byNumber = new Map<string, typeof rows>();
    for (const r of rows) {
      const nino = normaliseNationalInsuranceNo(r.nationalInsuranceNo);
      if (!nino) continue;
      byNumber.set(nino, [...(byNumber.get(nino) ?? []), r]);
    }
    const groups = [...byNumber.entries()].filter(
      ([, list]) => list.length > 1,
    );
    console.log(
      `Staff records with an NI number: ${rows.length}. Numbers on more than one record: ${groups.length}.`,
    );
    for (const [nino, list] of groups) {
      console.log(`\n••••••${nino.slice(-3)} (${list.length} records)`);
      for (const r of list) {
        const name = [
          r.employee.personalDetail?.firstName,
          r.employee.personalDetail?.lastName,
        ]
          .filter(Boolean)
          .join(' ');
        console.log(
          `  - ${name || 'Unnamed'}${r.employeeNumber ? ` (${r.employeeNumber})` : ''} · ${r.employee.isActive ? 'active' : 'inactive'} · /employee/${r.employeeId}/edit`,
        );
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main();
