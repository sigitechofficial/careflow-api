import { VacancyStatus } from '@prisma/client';
import { missingForPublish, missingForPublishMessage } from './vacancy-publish.util';
import { VacanciesService } from '../vacancies/vacancies.service';

const ALL = ['DESCRIPTION', 'PAY', 'LOCATION', 'HIRING_MANAGER'];
const complete = {
  description: 'Abeeha test: visiting care worker',
  salaryRange: null,
  payMin: 12.5,
  payMax: null,
  locationId: 'loc-1',
  hiringManagerId: 'emp-1',
};

describe('HR-2 what a vacancy needs before publishing', () => {
  it('lists what is missing, in the setting order', () => {
    expect(missingForPublish({ description: '  ' }, ALL)).toEqual(ALL);
    expect(missingForPublish(complete, ALL)).toEqual([]);
    expect(missingForPublish({ ...complete, payMin: null, salaryRange: '£12 an hour' }, ALL)).toEqual([]);
    expect(missingForPublish({ description: 'x' }, ['DESCRIPTION'])).toEqual([]);
  });

  it('words it for the office', () => {
    expect(missingForPublishMessage(['DESCRIPTION', 'PAY', 'LOCATION'], 'publish')).toBe(
      'Before publishing, add a description of the job, the pay and the branch.',
    );
    expect(missingForPublishMessage(['HIRING_MANAGER'], 'keep')).toMatch(/needs the hiring manager. Pause it first to remove it\./);
  });
});

describe('HR-2 publishing a vacancy', () => {
  function build(current: Record<string, unknown>, required = ALL) {
    const prisma = {
      vacancy: {
        findFirst: jest.fn().mockResolvedValue({ id: 'v1', ...current }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ ...current }),
        create: jest.fn(),
        update: jest.fn().mockRejectedValue(new Error('saved')),
      },
    };
    const carePolicies = { value: jest.fn().mockResolvedValue(required) };
    const svc = new VacanciesService(prisma as never, carePolicies as never);
    jest.spyOn(svc, 'getById').mockResolvedValue({} as never);
    return { svc, prisma };
  }
  const user = { id: 'u1' } as never;

  it('refuses to publish a draft with no description, pay, branch or manager', async () => {
    const { svc, prisma } = build({ status: VacancyStatus.DRAFT, description: null });
    await expect(svc.updateStatus(user, 'v1', { status: VacancyStatus.OPEN })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'VACANCY_NOT_READY_TO_PUBLISH', missing: ALL }),
    });
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  it('publishes a complete draft, and any draft when nothing is required', async () => {
    await expect(build({ status: VacancyStatus.DRAFT, ...complete }).svc.updateStatus(user, 'v1', { status: VacancyStatus.OPEN })).rejects.toThrow('saved');
    await expect(build({ status: VacancyStatus.DRAFT }, []).svc.updateStatus(user, 'v1', { status: VacancyStatus.OPEN })).rejects.toThrow('saved');
  });

  it('refuses to create an open vacancy without them, but saves a draft', async () => {
    const { svc, prisma } = build({});
    await expect(svc.create(user, { title: 'Abeeha test', employmentType: 'FULL_TIME' } as never)).rejects.toMatchObject({
      response: expect.objectContaining({ missing: ALL }),
    });
    prisma.vacancy.create.mockRejectedValue(new Error('saved'));
    await expect(svc.create(user, { title: 'Abeeha test', employmentType: 'FULL_TIME', status: 'DRAFT' } as never)).rejects.toThrow('saved');
  });

  it('on an open vacancy, refuses only removing what it had', async () => {
    const old = build({ status: VacancyStatus.OPEN, ...complete, hiringManagerId: null });
    // An older open vacancy with no manager can still be edited...
    await expect(old.svc.update(user, 'v1', { closingDate: '2027-01-31' } as never)).rejects.toThrow('saved');
    // ...but its description cannot be removed.
    await expect(old.svc.update(user, 'v1', { description: '' } as never)).rejects.toMatchObject({
      response: expect.objectContaining({ missing: ['DESCRIPTION'] }),
    });
  });
});
