import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { exceptionDetail } from './http-exception.filter';
import { timingReasonSide } from '../../scheduling/visit-delivery-assessment.util';

/** RT8: structured refusal detail reaches the client (it was dropped unless whitelisted). */
const body = (e: { getResponse(): unknown }) =>
  exceptionDetail(e.getResponse());

describe('exception detail pass-through (RT8)', () => {
  it('keeps contract fields and drops Nest envelope fields', () => {
    const d = body(
      new BadRequestException({
        code: 'TIMING_REASON_REQUIRED',
        message: 'A structured timing exception reason is required',
        part: 'END',
        side: 'late',
        durationExceptions: ['OVERRUN'],
      }),
    );
    expect(d).toEqual({
      code: 'TIMING_REASON_REQUIRED',
      part: 'END',
      side: 'late',
      durationExceptions: ['OVERRUN'],
    });
  });

  it('passes PRN, medication and rota detail that used to be dropped', () => {
    expect(
      body(
        new ConflictException({
          code: 'PRN_TOO_SOON',
          message: 'x',
          nextAllowedAt: '2026-12-10T12:35:00Z',
        }),
      ),
    ).toEqual({
      code: 'PRN_TOO_SOON',
      nextAllowedAt: '2026-12-10T12:35:00Z',
    });
    expect(
      body(
        new BadRequestException({
          message: 'x',
          conflict: { scheduledJobId: 'j1' },
        }),
      ),
    ).toEqual({
      conflict: { scheduledJobId: 'j1' },
    });
  });

  it('a plain message exception adds nothing', () => {
    expect(body(new NotFoundException('Scheduled job not found'))).toEqual({});
  });
});

describe('timingReasonSide (RT8)', () => {
  it('the end comes first, then the start', () => {
    expect(
      timingReasonSide({
        durationExceptions: ['OVERRUN'],
        timingStatus: 'LATE_START',
      }),
    ).toEqual({ part: 'END', side: 'late' });
    expect(
      timingReasonSide({
        durationExceptions: ['EARLY_END'],
        timingStatus: 'ON_TIME',
      }),
    ).toEqual({ part: 'END', side: 'early' });
    expect(
      timingReasonSide({
        durationExceptions: [],
        timingStatus: 'CRITICALLY_LATE',
      }),
    ).toEqual({ part: 'START', side: 'late' });
    expect(
      timingReasonSide({
        durationExceptions: [],
        timingStatus: 'EARLY_ARRIVAL',
      }),
    ).toEqual({ part: 'START', side: 'early' });
    expect(
      timingReasonSide({ durationExceptions: [], timingStatus: 'ON_TIME' }),
    ).toBeNull();
  });
});
