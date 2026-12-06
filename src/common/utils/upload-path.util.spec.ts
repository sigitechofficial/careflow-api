import { join, resolve } from 'path';
import { safeUploadPath, uuidUploadFileName } from './upload-path.util';

describe('uuidUploadFileName (RP-42)', () => {
  it('is a random UUID with a cleaned lower-case extension; nothing from the original name or time', () => {
    const a = uuidUploadFileName('Mrs Smith DNACPR 2026.PDF');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pdf$/);
    expect(a).not.toContain('Smith');
    expect(uuidUploadFileName('Mrs Smith DNACPR 2026.PDF')).not.toBe(a);
  });

  it('drops odd extensions (or uses the fallback)', () => {
    expect(uuidUploadFileName('x.ph p')).toMatch(/^[0-9a-f-]{36}$/);
    expect(uuidUploadFileName('noext', '.jpg')).toMatch(/^[0-9a-f-]{36}\.jpg$/);
    expect(uuidUploadFileName('../../etc/passwd')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('safeUploadPath', () => {
  const base = resolve('/srv/careflow/uploads');

  it('places a stored URL or relative path inside the uploads folder', () => {
    expect(safeUploadPath('/uploads/company/logo.png', base)).toBe(join(base, 'company', 'logo.png'));
    expect(safeUploadPath('service-users/doc.pdf', base)).toBe(join(base, 'service-users', 'doc.pdf'));
  });

  it('refuses anything that escapes the folder, is absolute, is empty or holds a NUL', () => {
    for (const bad of [
      '/uploads/../secrets.env',
      '../secrets.env',
      'company/../../etc/passwd',
      '/etc/passwd',
      'C:\Windows\win.ini',
      '..',
      '/uploads/',
      '',
      null,
      undefined,
      'company/logo.png\0.txt',
    ]) {
      expect(safeUploadPath(bad as string, base)).toBeNull();
    }
  });
});
