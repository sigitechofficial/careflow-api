import { BodyMapService } from './body-map.service';

type Escalate = (record: Record<string, unknown>) => Promise<unknown>;

function build() {
  const careAlerts = {
    raise: jest
      .fn()
      .mockResolvedValue({
        officeAlerted: true,
        alertId: 'exc-1',
        tier: 'URGENT',
        channels: ['board', 'bell'],
        carerAction: 'NONE',
      }),
  };
  const service = new BodyMapService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    careAlerts as never,
  );
  const escalate = (
    service as unknown as { escalateRecord: Escalate }
  ).escalateRecord.bind(service);
  return { careAlerts, escalate };
}

const base = {
  id: 'bm-1',
  serviceUserId: 'su-1',
  recordType: 'INJURY',
  title: 'Bruise',
  riskLevel: 'MEDIUM',
  safeguardingTriggered: false,
  managerReviewRequired: false,
  observationDetails: {
    scheduledJobId: 'job-1',
    recordedByEmployeeId: 'emp-1',
  },
  markers: [{ bodyPart: 'arm-lower-front', side: 'RIGHT' }],
};

describe('body map escalation (BM4)', () => {
  it('an unexplained injury raises a safeguarding alert on the visit', async () => {
    const { careAlerts, escalate } = build();
    const r = await escalate({
      ...base,
      safeguardingTriggered: true,
      managerReviewRequired: true,
    });
    expect(careAlerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'BODY_MAP_SAFEGUARDING',
        scheduledJobId: 'job-1',
        employeeId: 'emp-1',
        sourceId: 'bm-1',
        title: 'Possible safeguarding concern: Right arm lower front',
      }),
    );
    expect(r).toMatchObject({ officeAlerted: true });
  });

  it('a high-risk entry raises a high-risk alert', async () => {
    const { careAlerts, escalate } = build();
    await escalate({ ...base, riskLevel: 'URGENT' });
    expect(careAlerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'BODY_MAP_HIGH_RISK' }),
    );
  });

  it('a routine entry raises nothing', async () => {
    const { careAlerts, escalate } = build();
    expect(await escalate(base)).toBeNull();
    expect(careAlerts.raise).not.toHaveBeenCalled();
  });
});
