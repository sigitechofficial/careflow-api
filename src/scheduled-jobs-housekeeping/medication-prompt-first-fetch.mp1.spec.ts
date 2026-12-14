import { ScheduledJobsHousekeepingService } from './scheduled-jobs-housekeeping.service';
import * as promptSync from '../visit-tasks/visit-task-emar-prompt.sync';

/**
 * MP1: a Medication prompt added for a new round must be on the visit the FIRST time its tasks
 * are read. The prompt reconcile has to run before task placement is worked out.
 */
describe('MP1 medication prompt on the first fetch', () => {
  const STOP = new Error('stop after placement');

  function service(order: string[]) {
    const svc = Object.create(
      ScheduledJobsHousekeepingService.prototype,
    ) as Record<string, unknown>;
    svc.prisma = {
      scheduledJob: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'job1',
          serviceUserId: 'su1',
          scheduledStartDateTime: new Date('2026-12-11T11:45:00Z'),
          scheduledEndDateTime: new Date('2026-12-11T12:15:00Z'),
          visits: [],
        }),
      },
    };
    svc.actorUserId = () => 'u1';
    svc.assertJobForStaffActor = jest.fn().mockResolvedValue(undefined);
    svc.resolveJobTaskPlacement = jest.fn(() => {
      order.push('placement');
      return Promise.reject(STOP);
    });
    return svc as unknown as ScheduledJobsHousekeepingService;
  }

  afterEach(() => jest.restoreAllMocks());

  it('reconciles the prompts before placing the tasks on the visit', async () => {
    const order: string[] = [];
    jest
      .spyOn(promptSync, 'syncEmarMedicationPromptsForServiceUser')
      .mockImplementation(() => {
        order.push('sync');
        return Promise.resolve({
          added: ['new-prompt'],
          removed: [],
          medicationCountByRound: {},
        });
      });
    await expect(service(order).getVisitJobTasks('u1', 'job1')).rejects.toBe(
      STOP,
    );
    expect(order).toEqual(['sync', 'placement']);
  });

  it('a failed reconcile after a medicine change is logged and never fails the change', async () => {
    // A client with no usable database: the sync throws inside.
    const warn = jest.fn();
    await expect(
      promptSync.reconcileEmarPromptsAfterMedicationChange(
        {} as never,
        'su1',
        'u1',
        { warn },
      ),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Medication prompt sync for client su1 failed'),
    );
  });
});
