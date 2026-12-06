import {
  Controller,
  Get,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { existsSync, statSync } from 'fs';
import { extname, join, normalize, sep } from 'path';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { safeUploadPath, uploadBasePath } from '../common/utils/upload-path.util';
import { isPublicUpload, uploadRelativePath, verifyPrivateMediaSignature } from '../common/media/private-media.util';

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/octet-stream',
};

function uploadRoot(): string {
  return uploadBasePath();
}

function resolveSafeUploadPath(relativePath: string): string | null {
  const root = uploadRoot();
  let cleaned: string;
  try {
    cleaned = decodeURIComponent(relativePath)
      .replace(/^[/\\]+/, '')
      .replace(/\0/g, '');
  } catch {
    return null;
  }
  if (!cleaned || cleaned.split(/[/\\]/).includes('..')) {
    return null;
  }
  const absolute = normalize(join(root, cleaned));
  const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
  if (absolute !== root && !absolute.startsWith(rootWithSep)) {
    return null;
  }
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    return null;
  }
  return absolute;
}

/**
 * Public media stream for stored `/uploads/...` files on the public allow-list only (company logo,
 * care plan icons and pictures; see private-media.util.ts). Prefer `/files/uploads/...` over bare
 * `/uploads` on hosts where Apache/cPanel intercepts that path before Nest.
 *
 * Service user files are private (RP-42): `/files/private/...` serves them only with a valid,
 * unexpired signed link, which API responses issue to callers authorised to see the record.
 */
@ApiTags('Files')
@Controller('files')
export class FilesController {
  @Public()
  @Get(['uploads', 'uploads/*path'])
  @ApiOperation({ summary: 'Stream a public uploaded file (company logo, care plan icons and pictures)' })
  stream(@Req() req: Request, @Res() res: Response): void {
    const marker = '/files/uploads/';
    const pathOnly = (req.path || '').split('?')[0] ?? '';
    const idx = pathOnly.indexOf(marker);
    const relative = idx >= 0 ? pathOnly.slice(idx + marker.length) : '';
    const rel = uploadRelativePath(`/uploads/${relative}`);
    const absolute = rel && isPublicUpload(rel) ? resolveSafeUploadPath(relative) : null;
    if (!absolute) {
      res.status(404).json({ success: false, message: 'File not found' });
      return;
    }

    const mime = MIME_BY_EXT[extname(absolute).toLowerCase()] ?? 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(absolute);
  }

  @Public()
  @Get('private/*path')
  @ApiOperation({ summary: 'Stream a private service user file through a signed, expiring link issued by the API' })
  streamPrivate(
    @Req() req: Request,
    @Res() res: Response,
    @Query('exp') exp: string | undefined,
    @Query('sig') sig: string | undefined,
  ): void {
    const marker = '/files/private/';
    const pathOnly = (req.path || '').split('?')[0] ?? '';
    const idx = pathOnly.indexOf(marker);
    let relative: string | null = null;
    try {
      relative = idx >= 0 ? pathOnly.slice(idx + marker.length).split('/').map(decodeURIComponent).join('/') : null;
    } catch {
      relative = null;
    }
    const candidate = relative && verifyPrivateMediaSignature(relative, exp, sig) ? safeUploadPath(relative) : null;
    const absolute = candidate && existsSync(candidate) && statSync(candidate).isFile() ? candidate : null;
    if (!absolute) {
      // Same answer for a bad, expired or missing link and a missing file: ids cannot be probed.
      res.status(404).json({ success: false, message: 'File not found' });
      return;
    }
    const mime = MIME_BY_EXT[extname(absolute).toLowerCase()] ?? 'application/octet-stream';
    res.setHeader('Content-Type', mime === 'image/svg+xml' ? 'application/octet-stream' : mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Embeddable in the admin and portal pages (another origin), never cached by shared caches.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.sendFile(absolute);
  }
}
