/**
 * RP-42: service user files are not public. Static serving follows an allow-list (company logo,
 * care plan icons and pictures, and the listed staff areas pending their own move); service user
 * files are reached only through signed, expiring links that API responses issue, served
 * `Cache-Control: private, no-store`.
 */
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { publicUploadsOnly } from './public-uploads.middleware';
import {
  isPublicUpload,
  signPrivateMediaLinks,
  signedPrivateMediaUrl,
  storedPathFromSignedLink,
  unsignPrivateMediaLinks,
  verifyPrivateMediaSignature,
} from './private-media.util';
import { FilesController } from '../../files/files.controller';

const SECRET = process.env.JWT_ACCESS_TOKEN_SECRET;
beforeAll(() => {
  process.env.JWT_ACCESS_TOKEN_SECRET = 'test-secret';
});
afterAll(() => {
  process.env.JWT_ACCESS_TOKEN_SECRET = SECRET;
});

function runMiddleware(path: string): number | 'next' {
  let status: number | 'next' = 'next';
  publicUploadsOnly(
    { path },
    { status: (c: number) => ((status = c), { json: () => undefined }) },
    () => undefined,
  );
  return status;
}

describe('static uploads allow-list', () => {
  it.each([
    '/uploads/company/logo-1.png',
    '/files/uploads/company/logo-1.png',
    '/uploads/care-pathway/pictures/bath.png',
    '/uploads/care-pathway/forms/icon.svg',
    '/uploads/gallery-images/static-content_form_bath.png',
  ])('serves public organisation assets: %s', (path) => {
    expect(runMiddleware(path)).toBe('next');
  });

  it.each([
    '/uploads/service-users/photos/photo-1.jpg',
    '/files/uploads/service-users/photos/photo-1.jpg',
    '/uploads/service-users/initial-assessment/pictures/initial-assessment-1.jpg',
    '/uploads/service-users/documents/doc-1.pdf',
    '/uploads/body-map/photos/a.jpg',
    '/uploads/employee-app-observations/job/a.jpg',
    '/uploads/incidents/a.pdf',
    '/uploads/referral-mailbox/e/a.pdf',
    '/uploads/policies/a.pdf',
    '/uploads/cqc-evidence/a.pdf',
    '/uploads/anything-new/a.pdf',
    // Encoding, case and traversal tricks land on a private file and are refused.
    '/uploads/company/..%2Fservice-users/photos/photo-1.jpg',
    '/uploads/company/../service-users/photos/photo-1.jpg',
    '/UPLOADS/service-users/photos/photo-1.jpg',
    '/uploads/%73ervice-users/photos/photo-1.jpg',
  ])('refuses everything else with 404: %s', (path) => {
    expect(runMiddleware(path)).toBe(404);
  });

  it('leaves other routes alone', () => {
    expect(runMiddleware('/service-users/abc')).toBe('next');
    expect(runMiddleware('/files/private/service-users/photos/a.jpg')).toBe('next');
  });

  it('staff and recruitment files are private too (only organisation assets are public)', () => {
    expect(isPublicUpload('employees/photos/a.jpg')).toBe(false);
    expect(isPublicUpload('employees/documents/a.pdf')).toBe(false);
    expect(isPublicUpload('recruitment/candidates/cv.pdf')).toBe(false);
    expect(isPublicUpload('service-users/photos/a.jpg')).toBe(false);
    expect(runMiddleware('/uploads/employees/hr-documents/a.pdf')).toBe(404);
    expect(runMiddleware('/files/uploads/recruitment/candidates/cv.pdf')).toBe(404);
  });

  it('staff and candidate files get signed links in responses', () => {
    const out = signPrivateMediaLinks({
      photoUrl: '/uploads/employees/photos/p.jpg',
      cvFileUrl: '/uploads/recruitment/candidates/cv.pdf',
    }) as { photoUrl: string; cvFileUrl: string };
    expect(out.photoUrl).toMatch(/^\/files\/private\/employees\/photos\/p\.jpg\?exp=/);
    expect(out.cvFileUrl).toMatch(/^\/files\/private\/recruitment\/candidates\/cv\.pdf\?exp=/);
  });
});

describe('signed links for service user files', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const stored = '/uploads/service-users/photos/photo-1.jpg';

  it('a signed link is bound to its file and expires', () => {
    const url = signedPrivateMediaUrl(stored, now);
    expect(url.startsWith('/files/private/service-users/photos/photo-1.jpg?exp=')).toBe(true);
    const q = new URLSearchParams(url.split('?')[1]);
    const exp = q.get('exp')!;
    const sig = q.get('sig')!;
    expect(verifyPrivateMediaSignature('service-users/photos/photo-1.jpg', exp, sig, now)).toBe(true);
    expect(verifyPrivateMediaSignature('service-users/photos/photo-2.jpg', exp, sig, now)).toBe(false);
    expect(verifyPrivateMediaSignature('service-users/photos/photo-1.jpg', exp, sig.slice(1) + 'x', now)).toBe(false);
    expect(verifyPrivateMediaSignature('service-users/photos/photo-1.jpg', exp, sig, Number(exp) + 1)).toBe(false);
    expect(verifyPrivateMediaSignature('service-users/photos/photo-1.jpg', undefined, sig, now)).toBe(false);
  });

  it('only signed-link areas can be opened this way (not mailbox, incident or policy files)', () => {
    const url = signedPrivateMediaUrl('/uploads/incidents/a.pdf', now);
    const q = new URLSearchParams(url.split('?')[1]);
    expect(verifyPrivateMediaSignature('incidents/a.pdf', q.get('exp')!, q.get('sig')!, now)).toBe(false);
  });

  it('responses carry signed links for stored private paths, at any depth; public paths are unchanged', () => {
    const body = {
      data: {
        photoUrl: stored,
        logoUrl: '/uploads/company/logo.png',
        docs: [{ fileUrl: '/uploads/service-users/documents/doc-1.pdf' }],
        note: 'see /uploads/service-users/photos/photo-1.jpg',
      },
    };
    const out = signPrivateMediaLinks(body, now) as typeof body;
    expect(out.data.photoUrl).toMatch(/^\/files\/private\/service-users\/photos\/photo-1\.jpg\?exp=\d+&sig=/);
    expect(out.data.docs[0]!.fileUrl).toMatch(/^\/files\/private\/service-users\/documents\/doc-1\.pdf\?/);
    expect(out.data.logoUrl).toBe('/uploads/company/logo.png');
    expect(out.data.note).toBe(body.data.note);
    expect(body.data.photoUrl).toBe(stored); // input not changed
  });

  it('links sent back by a client are stored as the plain path (relative or absolute)', () => {
    const link = signedPrivateMediaUrl(stored, now);
    expect(storedPathFromSignedLink(link)).toBe(stored);
    expect(storedPathFromSignedLink(`https://api.example.test${link}&v=3`)).toBe(stored);
    expect(unsignPrivateMediaLinks({ photoUrl: `/api${link}` })).toEqual({ photoUrl: stored });
    expect(storedPathFromSignedLink('/files/private/incidents/a.pdf?sig=x')).toBe('/files/private/incidents/a.pdf?sig=x');
  });
});

describe('FilesController private stream', () => {
  const root = join(tmpdir(), `careflow-private-media-${process.pid}`);
  const prevBase = process.env.UPLOAD_BASE_PATH;
  beforeAll(() => {
    mkdirSync(join(root, 'service-users', 'photos'), { recursive: true });
    writeFileSync(join(root, 'service-users', 'photos', 'photo-1.jpg'), 'jpg');
    process.env.UPLOAD_BASE_PATH = root;
  });
  afterAll(() => {
    process.env.UPLOAD_BASE_PATH = prevBase;
    rmSync(root, { recursive: true, force: true });
  });

  function call(url: string) {
    const [path, query] = url.split('?');
    const q = new URLSearchParams(query ?? '');
    const headers: Record<string, string> = {};
    const res: any = {
      statusCode: 200,
      sent: null as string | null,
      setHeader: (k: string, v: string) => (headers[k] = v),
      status(c: number) {
        this.statusCode = c;
        return this;
      },
      json() {
        return this;
      },
      sendFile(p: string) {
        this.sent = p;
      },
    };
    new FilesController().streamPrivate({ path } as never, res, q.get('exp') ?? undefined, q.get('sig') ?? undefined);
    return { res, headers };
  }

  it('serves the file for a valid link with Cache-Control private, no-store', () => {
    const { res, headers } = call(signedPrivateMediaUrl('/uploads/service-users/photos/photo-1.jpg'));
    expect(res.statusCode).toBe(200);
    expect(res.sent).toBe(join(root, 'service-users', 'photos', 'photo-1.jpg'));
    expect(headers['Cache-Control']).toBe('private, no-store');
    expect(headers['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('404 without a signature, with a forged one, or for a public-path stream of a private file', () => {
    expect(call('/files/private/service-users/photos/photo-1.jpg').res.statusCode).toBe(404);
    expect(call('/files/private/service-users/photos/photo-1.jpg?exp=9999999999999&sig=abc').res.statusCode).toBe(404);
    const res: any = { status: jest.fn(() => res), json: jest.fn(), setHeader: jest.fn(), sendFile: jest.fn() };
    new FilesController().stream({ path: '/files/uploads/service-users/photos/photo-1.jpg' } as never, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.sendFile).not.toHaveBeenCalled();
  });
});
