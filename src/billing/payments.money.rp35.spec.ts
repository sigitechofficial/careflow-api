/**
 * RP-35: receivables money is exact (Prisma.Decimal / pounds and pence strings), never a JavaScript float.
 * A guard over the payment allocation code, so a `Number(` on money cannot come back unnoticed.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const FILES = ['payments.service.ts'];

describe('RP-35 no floating-point money in payment allocation', () => {
  it.each(FILES)('%s has no Number( / parseFloat / .toNumber() on money', (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    const offenders = source
      .split('\n')
      .map((line, i) => ({ line: line.trim(), n: i + 1 }))
      .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*'))
      .filter(({ line }) => /\bNumber\(|parseFloat\(|\.toNumber\(\)/.test(line));
    expect(offenders).toEqual([]);
  });
});
