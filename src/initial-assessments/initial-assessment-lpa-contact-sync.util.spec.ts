import { lpaContactWrite, parseLpaContactText, splitContactName } from './initial-assessment-lpa-contact-sync.util';

const contact = (over: Partial<Parameters<typeof lpaContactWrite>[1] & object> = {}) => ({
  firstName: 'Sarah',
  lastName: null,
  phone: null,
  mobile: null,
  email: null,
  address: null,
  ...over,
});

describe('initial assessment → LPA (Power of Attorney) contact', () => {
  it('reads the LPA widget text and older free text', () => {
    expect(parseLpaContactText('Contact: 07700 900123\nAddress: 1 High St')).toEqual({ contact: '07700 900123', address: '1 High St' });
    expect(parseLpaContactText('<p>Call Sarah</p><p>evenings</p>')).toEqual({ contact: 'Call Sarah, evenings', address: '' });
    expect(parseLpaContactText(null)).toEqual({ contact: '', address: '' });
  });

  it('splits a name', () => {
    expect(splitContactName('Sarah Jane Khan')).toEqual({ firstName: 'Sarah Jane', lastName: 'Khan' });
    expect(splitContactName('Sarah')).toEqual({ firstName: 'Sarah', lastName: null });
  });

  it('creates the contact when there is none (needs a name)', () => {
    expect(lpaContactWrite({ name: 'Sarah Khan', contact: 'sarah@example.com', address: '1 High St' }, null)).toEqual({
      create: { firstName: 'Sarah', lastName: 'Khan', phone: null, email: 'sarah@example.com', address: '1 High St' },
    });
    expect(lpaContactWrite({ name: '', contact: '0770', address: '' }, null)).toBeNull();
  });

  it('only fills empty details on an existing contact', () => {
    expect(lpaContactWrite({ name: 'Sarah Khan', contact: '0770', address: '1 High St' }, contact({ address: 'Old address' }))).toEqual({
      update: { lastName: 'Khan', phone: '0770' },
    });
    expect(lpaContactWrite({ name: 'Sarah Khan', contact: '0770', address: '' }, contact({ lastName: 'Khan', mobile: '0711' }))).toBeNull();
    // A different person's name does not rename the contact.
    expect(lpaContactWrite({ name: 'Omar Ali', contact: '', address: '' }, contact())).toBeNull();
  });
});
