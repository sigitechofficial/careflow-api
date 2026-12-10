import { ForbiddenException } from '@nestjs/common';
import { EmployeeAppProfileController } from './employee-app-profile.controller';

/** ME-P2 follow-up: the profile tells the app whether the carer may change their emergency contacts. */
function controller(setting: string) {
  const profileService = { getMyProfile: jest.fn().mockResolvedValue({ data: { id: 'e1', emergencyContacts: [] } }) };
  const contacts = { create: jest.fn() };
  const carePolicies = { value: jest.fn().mockResolvedValue(setting) };
  return new EmployeeAppProfileController(profileService as never, contacts as never, carePolicies as never);
}
const user = { id: 'u1', employeeId: 'e1' } as never;

describe('canEditEmergencyContacts (CARER_EDITS_EMERGENCY_CONTACTS)', () => {
  it('is true by default and the profile keeps its other fields', async () => {
    await expect(controller('YES').myProfile(user)).resolves.toEqual({
      data: { id: 'e1', emergencyContacts: [], canEditEmergencyContacts: true },
    });
  });

  it('is false when the office turns it off, and adding is refused', async () => {
    const c = controller('NO');
    await expect(c.myProfile(user)).resolves.toMatchObject({ data: { canEditEmergencyContacts: false } });
    await expect(c.addEmergencyContact(user, {} as never, {} as never)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
