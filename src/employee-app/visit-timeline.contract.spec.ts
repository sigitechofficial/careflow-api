import { METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { EmployeeAppVisitsController } from './employee-app-visits.controller';
import { EmployeeAppBodyMapController } from './employee-app-body-map.controller';
import { VISIT_WRITE_TIMELINE_CONTRACT } from './visit-timeline.contract';

const WRITES = new Set<number>([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

function writeHandlers(controller: { prototype: object }): string[] {
  const proto = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto).filter((name) => {
    const fn = proto[name];
    if (typeof fn !== 'function' || name === 'constructor') return false;
    const method = Reflect.getMetadata(METHOD_METADATA, fn) as
      | number
      | undefined;
    return method != null && WRITES.has(method);
  });
}

describe('every carer-app visit write is in the visit-log contract (RC12, X20)', () => {
  const controllers = {
    EmployeeAppVisitsController,
    EmployeeAppBodyMapController,
  };

  it.each(Object.entries(controllers))(
    '%s: each write endpoint is listed, and nothing stale',
    (name, controller) => {
      const handlers = writeHandlers(controller).sort();
      const listed = Object.keys(
        VISIT_WRITE_TIMELINE_CONTRACT[name] ?? {},
      ).sort();
      expect(handlers.length).toBeGreaterThan(0);
      expect(handlers).toEqual(listed);
    },
  );

  it('a write left out of the log says why', () => {
    for (const rules of Object.values(VISIT_WRITE_TIMELINE_CONTRACT)) {
      for (const rule of Object.values(rules)) {
        if ('notLogged' in rule)
          expect(rule.notLogged.length).toBeGreaterThan(20);
        else expect(rule.logs.length).toBeGreaterThan(0);
      }
    }
  });

  it('SOS and consent, which once skipped the log, are logged', () => {
    expect(
      VISIT_WRITE_TIMELINE_CONTRACT.EmployeeAppVisitsController.sendSos,
    ).toEqual({ logs: ['sos'] });
    expect(
      VISIT_WRITE_TIMELINE_CONTRACT.EmployeeAppVisitsController.saveCareConsent,
    ).toEqual({
      logs: ['consent'],
    });
  });
});
