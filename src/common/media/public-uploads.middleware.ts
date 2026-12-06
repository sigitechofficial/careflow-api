import { posix } from 'path';
import { isPublicUpload, uploadRelativePath } from './private-media.util';

type Req = { path: string };
type Res = { status: (code: number) => { json: (body: unknown) => void } };

/**
 * Static `/uploads/*` and `/files/uploads/*` requests pass only for the public allow-list
 * (private-media.util.ts); anything else is 404, the same answer as a missing file. The path is
 * decoded and normalised before the check, so encoding, case and `..` tricks cannot get round it.
 */
export function publicUploadsOnly(req: Req, res: Res, next: () => void): void {
  const path = req.path ?? '';
  let lower: string;
  try {
    lower = decodeURIComponent(path).replace(/\\/g, '/').toLowerCase();
  } catch {
    res.status(400).json({ success: false, message: 'Bad request' });
    return;
  }
  const isUploads = (p: string) => p.startsWith('/uploads/') || p === '/uploads' || p.startsWith('/files/uploads/') || p === '/files/uploads';
  // Normalise first so "/x/../uploads/..." and "/uploads/a/../../uploads/..." are judged by where they land.
  const normalised = posix.normalize(lower);
  if (!isUploads(normalised) && !isUploads(lower)) {
    next();
    return;
  }
  const rel = uploadRelativePath(path);
  if (rel && isPublicUpload(rel)) {
    next();
    return;
  }
  res.status(404).json({ success: false, message: 'Not found' });
}
