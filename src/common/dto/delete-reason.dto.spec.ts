import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DeleteReasonDto } from './delete-reason.dto';

/** SET-1: reasons travel in the request body, never in the web address. */
describe('DeleteReasonDto', () => {
  const check = async (body: object) => {
    const dto = plainToInstance(DeleteReasonDto, body);
    return { reason: dto.reason, errors: (await validate(dto)).length };
  };

  it('trims the reason, allows none and refuses one that is too long', async () => {
    expect(await check({ reason: '  Added by mistake ' })).toEqual({ reason: 'Added by mistake', errors: 0 });
    expect(await check({})).toEqual({ reason: undefined, errors: 0 });
    expect((await check({ reason: 'x'.repeat(501) })).errors).toBe(1);
  });

  it('no endpoint reads a reason or note from the web address', () => {
    const root = join(__dirname, '../..');
    const offenders = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.controller.ts'))
      .filter((f) => /@Query\('(reason|note|notes|comment)'/.test(readFileSync(join(root, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
