import { ConflictException } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter';

function run(exception: unknown) {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const host = { switchToHttp: () => ({ getResponse: () => ({ status }) }) } as never;
  new HttpExceptionFilter().catch(exception, host);
  return { status: (status.mock.calls[0] as unknown[])[0], body: (json.mock.calls[0] as unknown[])[0] as Record<string, unknown> };
}

describe('HttpExceptionFilter — refusal details the admin acts on', () => {
  it('RP-12: passes the care-start gates, override flag and roster reasons through', () => {
    const readiness = { serviceUserId: 'su1', blocking: ['FUNDING'], gates: [{ code: 'FUNDING', met: false }] };
    const { status, body } = run(
      new ConflictException({ code: 'CARE_START_NOT_READY', message: 'Cannot start care', readiness, canOverride: true, reasons: ['x'] }),
    );
    expect(status).toBe(409);
    expect(body).toEqual(expect.objectContaining({ code: 'CARE_START_NOT_READY', message: 'Cannot start care', readiness, canOverride: true, reasons: ['x'] }));
  });

  it('RP-12: passes duplicate matches through; RP-19: passes billing blockers through', () => {
    const { body } = run(new ConflictException({ code: 'DUPLICATE_SERVICE_USER', message: 'dup', matches: [{ id: 'a' }], otherBranchMatches: 1 }));
    expect(body).toEqual(expect.objectContaining({ matches: [{ id: 'a' }], otherBranchMatches: 1 }));
    const b = run(new ConflictException({ code: 'QUOTE_BILLING_NOT_READY', message: 'no', blockers: [{ code: 'CLIENT_PAYER_MISSING' }] })).body;
    expect(b.blockers).toEqual([{ code: 'CLIENT_PAYER_MISSING' }]);
  });

  it('adds nothing for a plain error', () => {
    const { body } = run(new ConflictException('plain'));
    expect(Object.keys(body).sort()).toEqual(['errors', 'message', 'success']);
  });
});
