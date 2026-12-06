import { CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile } from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { signPrivateMediaLinks, unsignPrivateMediaLinks } from './private-media.util';

/**
 * RP-42: service user files are private storage. Every API response carries their stored paths
 * (`/uploads/service-users/...`, body map and visit photos) as short-lived signed links, issued only
 * in a response the caller was authorised and branch-scoped to receive; links a client sends back in
 * a request body are turned into the stored path again, so stored values never hold a link.
 */
@Injectable()
export class PrivateMediaInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const req = context.switchToHttp().getRequest<{ body?: unknown; path?: string }>();
      // Emails posted by a mail service are stored as received.
      if (req.body && typeof req.body === 'object' && !String(req.path ?? '').startsWith('/referral-mailbox/inbound')) {
        req.body = unsignPrivateMediaLinks(req.body);
      }
    }
    return next.handle().pipe(map((result) => (result instanceof StreamableFile ? result : signPrivateMediaLinks(result))));
  }
}
