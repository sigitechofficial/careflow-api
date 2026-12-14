import {
  aboutMeAnswerText,
  aboutMeKeyForQuestion,
  aboutMePrefillKey,
  applyAboutMeAnswers,
  composeDomesticSupport,
  isAboutMeJsonEmpty,
  parseAboutMeJson,
  practicalCareAboutMeChanges,
} from './initial-assessment-about-me-sync.util';

describe('initial assessment → About Me profile sync', () => {
  it('reads only About Me prefill keys', () => {
    expect(aboutMePrefillKey({ prefillKey: 'aboutMe_hobbiesAndInterests' })).toBe('aboutMe_hobbiesAndInterests');
    expect(aboutMePrefillKey({ prefillKey: 'nhsNumber' })).toBeNull();
    expect(aboutMePrefillKey(null)).toBeNull();
    expect(aboutMePrefillKey(['x'])).toBeNull();
  });

  it('turns rich text answers into plain text', () => {
    expect(aboutMeAnswerText('<p>Cricket</p><p>Gardening &amp; birds</p>')).toBe('Cricket\n\nGardening & birds');
    expect(aboutMeAnswerText('  plain  ')).toBe('plain');
    expect(aboutMeAnswerText(null)).toBe('');
  });

  it('keeps other stored fields and fills a full routine grid', () => {
    const about = parseAboutMeJson(JSON.stringify({ version: 1, myChildhood: 'Lahore', routine: { monday: { getUp: '7am' } } }));
    expect(about.myChildhood).toBe('Lahore');
    expect(about.routine.monday!.getUp).toBe('7am');
    expect(about.routine.sunday!.bedtime).toBe('');
    expect(parseAboutMeJson('not json').version).toBe(1);
  });

  it('writes plain fields, routine cells and merged questions', () => {
    const about = parseAboutMeJson(
      JSON.stringify({ version: 1, whatMakesMeHappy: 'Music', whatMakesAGoodDay: 'Sunshine', favouriteRooms: 'Garden' }),
    );
    const changed = applyAboutMeAnswers(about, [
      { prefillKey: 'aboutMe_hobbiesAndInterests', text: 'Cricket' },
      { prefillKey: 'aboutMe_routine_monday_breakfast', text: 'Tea and toast' },
      { prefillKey: 'aboutMe_happyGoodDay', text: 'Music\nSunshine\nVisits' },
      { prefillKey: 'aboutMe_unknownThing', text: 'ignored' },
      { prefillKey: 'aboutMe_routine_funday_getUp', text: 'ignored' },
    ]);
    expect(changed).toBe(true);
    expect(about.hobbiesAndInterests).toBe('Cricket');
    expect(about.routine.monday!.breakfast).toBe('Tea and toast');
    expect(about.whatMakesMeHappy).toBe('Music\nSunshine\nVisits');
    expect(about.whatMakesAGoodDay).toBe('');
    expect(about.favouriteRooms).toBe('Garden');
    expect(about.unknownThing).toBeUndefined();
  });

  it('reports no change when the values are already there', () => {
    const about = parseAboutMeJson(JSON.stringify({ version: 1, myEducation: 'School' }));
    expect(applyAboutMeAnswers(about, [{ prefillKey: 'aboutMe_myEducation', text: 'School' }])).toBe(false);
  });

  it('links the §1.4 bathing question to personal hygiene', () => {
    expect(aboutMeKeyForQuestion({ metadata: { specRef: '1.4' }, questionText: 'Bathing / shower and dressing preferences' })).toBe(
      'aboutMe_personalHygiene',
    );
    expect(aboutMeKeyForQuestion({ metadata: { prefillKey: 'aboutMe_myEducation' }, questionText: 'x' })).toBe('aboutMe_myEducation');
    expect(aboutMeKeyForQuestion({ metadata: { specRef: '1.4' }, questionText: 'Something else' })).toBeNull();
  });

  it('maps changed Practical tasks notes to shopping and domestic support', () => {
    expect(practicalCareAboutMeChanges({ shopping: 'Online order' }, { shopping: 'Online order', laundry: 'Weekly' })).toEqual([
      { prefillKey: 'aboutMe_domesticSupport', text: 'Laundry: Weekly' },
    ]);
    expect(practicalCareAboutMeChanges(undefined, { shopping: ' Daughter shops ', cleaning: 'Hoovering' })).toEqual([
      { prefillKey: 'aboutMe_shoppingArrangements', text: 'Daughter shops' },
      { prefillKey: 'aboutMe_domesticSupport', text: 'Hoovering' },
    ]);
    expect(practicalCareAboutMeChanges({ shopping: 'A', laundry: 'B' }, { shopping: 'A', laundry: 'B', financeAssistance: 'C' })).toEqual([]);
    expect(composeDomesticSupport('Weekly', 'Hoovering')).toBe('Laundry: Weekly\nCleaning and housework: Hoovering');
    // The Practical tasks boxes are rich text.
    expect(practicalCareAboutMeChanges({}, { shopping: '<p>Online order</p>', laundry: '<p>Weekly</p>' })).toEqual([
      { prefillKey: 'aboutMe_shoppingArrangements', text: 'Online order' },
      { prefillKey: 'aboutMe_domesticSupport', text: 'Laundry: Weekly' },
    ]);
  });

  it('knows an empty profile', () => {
    expect(isAboutMeJsonEmpty(parseAboutMeJson(null))).toBe(true);
    const about = parseAboutMeJson(null);
    applyAboutMeAnswers(about, [{ prefillKey: 'aboutMe_routine_friday_lunch', text: 'Soup' }]);
    expect(isAboutMeJsonEmpty(about)).toBe(false);
  });
});
