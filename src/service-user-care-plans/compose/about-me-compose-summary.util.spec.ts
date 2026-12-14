import { parseAboutMeReferenceJson } from './about-me-compose-summary.util';

describe('parseAboutMeReferenceJson', () => {
  it('extracts person-centred fields from About Me JSON', () => {
    const summary = parseAboutMeReferenceJson(
      JSON.stringify({
        version: 1,
        whatIsMostImportantToMe: 'Stay at home',
        peopleImportantToMe: 'Sarah (daughter)',
        howAndWhenToSupportMe: 'Morning personal care',
        howICommunicate: 'Clear speech',
        personalHygiene: 'Shower in morning',
        foodDrinksLike: 'Tea',
        foodDrinksDontLike: 'Shellfish',
        whatMakesMeHappy: 'Radio',
        whatMakesMeUnhappy: 'Being rushed',
        whatMakesAGoodDay: 'Garden time',
        myOccupation: 'Teacher',
        whereIAmFrom: 'Leeds',
        nightSupport: 'Night light',
        routine: {
          monday: { breakfast: '9am porridge' },
        },
      }),
    );
    expect(summary?.whatMattersMost).toBe('Stay at home');
    expect(summary?.peopleImportant).toBe('Sarah (daughter)');
    expect(summary?.foodPreferences).toContain('Tea');
    expect(summary?.routineSummary).toBe('Breakfast (Monday): 9am porridge');
    expect(summary?.lifeHistoryInterests).toContain('Leeds');
    expect(summary?.goodDay).toBe('Garden time');
    expect(summary?.nightSupport).toBe('Night light');
  });

  it('writes a same-every-day slot once and keeps each different day, with no line cap', () => {
    const days = [
      'sunday',
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
    ];
    const routine: Record<string, Record<string, string>> = {};
    for (const day of days) {
      routine[day] = {
        getUp: 'Around 7:30',
        breakfast: 'Porridge',
        lunch: 'Ready meal',
        afternoon: '',
        teaTime: 'Sandwich',
        bedtime: 'In bed by 21:00',
      };
    }
    routine.sunday.afternoon = 'Niece visits';
    routine.wednesday.afternoon = 'Talking newspaper';
    const summary = parseAboutMeReferenceJson(
      JSON.stringify({ version: 1, routine }),
    );
    expect(summary?.routineSummary).toBe(
      [
        'Get up: Around 7:30',
        'Breakfast: Porridge',
        'Lunch: Ready meal',
        'Afternoon (Wednesday): Talking newspaper',
        'Afternoon (Sunday): Niece visits',
        'Tea time: Sandwich',
        'Bedtime: In bed by 21:00',
      ].join('\n'),
    );
  });

  it('labels weekday and weekend groups', () => {
    const routine: Record<string, Record<string, string>> = {};
    for (const day of ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'])
      routine[day] = { getUp: '7am' };
    for (const day of ['saturday', 'sunday']) routine[day] = { getUp: '9am' };
    const summary = parseAboutMeReferenceJson(
      JSON.stringify({ version: 1, routine }),
    );
    expect(summary?.routineSummary).toBe(
      'Get up (Weekdays): 7am\nGet up (Weekends): 9am',
    );
  });
});
