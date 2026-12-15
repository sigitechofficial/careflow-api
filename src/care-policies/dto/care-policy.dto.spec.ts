import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SetCarePolicyDto } from './care-policy.dto';

const errors = async (body: object) =>
  (await validate(plainToInstance(SetCarePolicyDto, body))).map((e) => e.property);

describe('SetCarePolicyDto', () => {
  it('accepts null, which switches a rule off where the rule allows it', async () => {
    expect(await errors({ level: 'ORGANISATION', value: null })).toEqual([]);
  });

  it('still requires a value', async () => {
    expect(await errors({ level: 'ORGANISATION' })).toEqual(['value']);
  });

  it('accepts an ordinary value', async () => {
    expect(await errors({ level: 'ORGANISATION', value: 7 })).toEqual([]);
  });
});
