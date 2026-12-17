import { BadRequestException, Injectable } from '@nestjs/common';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { ageInFullYears } from '../billing/pay-compliance.util';

export const EMPLOYEE_MIN_AGE_RULE = 'EMPLOYEE_MIN_AGE';

/**
 * W-2: Care policies › Staff records › "Minimum employee age". Checked by the API wherever a date of birth is
 * saved, so every screen, the Care app sign-up and any other caller follow the same rule. Only a new or changed
 * date of birth is checked: a record saved before the limit was raised can still be edited.
 */
@Injectable()
export class EmployeeMinimumAgeService {
  constructor(private readonly policies: CarePolicyService) {}

  minimumAge(): Promise<number> {
    return this.policies.value<number>(EMPLOYEE_MIN_AGE_RULE);
  }

  async assertOldEnough(
    dateOfBirth: Date | null | undefined,
    saved: Date | null = null,
  ): Promise<void> {
    if (!dateOfBirth) return;
    const day = (d: Date) => d.toISOString().slice(0, 10);
    if (saved && day(saved) === day(dateOfBirth)) return;
    const today = new Date();
    if (dateOfBirth > today) {
      throw new BadRequestException({
        code: 'DATE_OF_BIRTH_IN_FUTURE',
        field: 'dateOfBirth',
        message: 'Date of birth cannot be in the future.',
      });
    }
    const minimumAge = await this.minimumAge();
    if (ageInFullYears(dateOfBirth, today) < minimumAge) {
      throw new BadRequestException({
        code: 'EMPLOYEE_UNDER_MINIMUM_AGE',
        field: 'dateOfBirth',
        minimumAge,
        message: `Staff must be at least ${minimumAge} years old. Check the date of birth.`,
      });
    }
  }
}
