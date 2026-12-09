import { Logger, forwardRef, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { UsersService } from '../users/users.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { NotificationsService } from './notifications.service';
import { corsOrigin } from '../config/cors-origins.util';
import { stripSecretFields } from '../common/security/secret-fields';
import { isReviewerOnly } from '../common/auth/independent-reviewer';

@WebSocketGateway({
  namespace: '/notifications',
  cors: { origin: corsOrigin(), credentials: true },
})
export class NotificationsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(NotificationsGateway.name);

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly usersService: UsersService,
    private readonly auditLogs: AuditLogsService,
    @Inject(forwardRef(() => NotificationsService))
    private readonly notificationsService: NotificationsService,
  ) {}

  emitNotificationNew(userId: string, payload: Record<string, unknown>) {
    // Socket frames skip the HTTP response interceptor, so strip credential columns here as well.
    this.server.to(`user:${userId}`).emit('notification:new', stripSecretFields(payload));
  }

  emitNotificationRead(userId: string, payload: { id: string; readAt: string }) {
    this.server.to(`user:${userId}`).emit('notification:read', payload);
  }

  emitNotificationReadAll(userId: string, payload: { readAt: string }) {
    this.server.to(`user:${userId}`).emit('notification:read-all', payload);
  }

  emitNotificationDismissed(userId: string, payload: { id: string; dismissedAt: string }) {
    this.server.to(`user:${userId}`).emit('notification:dismissed', payload);
  }

  /** The condition behind the alert no longer holds (visit checked in, request decided, superseded). */
  emitNotificationResolved(userId: string, payload: { id: string; resolvedAt: string; resolvedReason: string }) {
    this.server.to(`user:${userId}`).emit('notification:resolved', payload);
  }

  /** A1 / D5: the alert behind a notification was handled by someone. */
  emitNotificationHandled(
    userId: string,
    payload: { id: string; handledAt: string; handledByName: string; handledAction: string },
  ) {
    this.server.to(`user:${userId}`).emit('notification:handled', payload);
  }

  emitUnreadCount(userId: string, count: number) {
    this.server.to(`user:${userId}`).emit('notification:unread-count', { count });
  }

  async handleConnection(client: Socket) {
    const raw =
      (typeof client.handshake.auth?.token === 'string' && client.handshake.auth.token) ||
      (typeof client.handshake.headers?.authorization === 'string'
        ? client.handshake.headers.authorization.replace(/^Bearer\s+/i, '')
        : null);
    if (!raw) {
      this.logger.warn('Socket connect rejected: missing token');
      client.disconnect(true);
      return;
    }
    try {
      const secret = this.config.get<string>('JWT_ACCESS_TOKEN_SECRET');
      const payload = await this.jwt.verifyAsync<{ sub: string; typ?: string }>(raw, { secret });
      if (payload.typ === 'ti') {
        client.disconnect(true);
        return;
      }
      const ctx = await this.usersService.getAuthContext(payload.sub);
      if (!ctx) {
        client.disconnect(true);
        return;
      }
      // An independent reviewer's account (only role "Independent reviewer") never gets the
      // notifications socket: notifications are staff traffic and the account reaches nothing but
      // "Surveys to record". Fail closed: roles we can't read are refused too.
      if (!Array.isArray(ctx.roles) || isReviewerOnly(ctx)) {
        this.logger.warn('Socket connect rejected: independent reviewer account (or roles unreadable)');
        client.disconnect(true);
        return;
      }
      client.data.userId = ctx.id;
      client.data.roles = ctx.roles ?? [];
      await client.join(`user:${ctx.id}`);
      for (const role of ctx.roles ?? []) {
        await client.join(`role:${role}`);
      }
      // Not written to the audit log: a socket opens on every page load and reconnect, which buried
      // the real actions (about 1,100 connect/disconnect rows in two days, logged as UPDATE). Sign-in
      // and sign-out are what the audit log records about a session.
      this.logger.debug(`Socket connected user=${ctx.id} socket=${client.id}`);
    } catch (e) {
      this.logger.warn(`Socket connect rejected: ${e instanceof Error ? e.message : 'invalid token'}`);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    const userId = client.data?.userId as string | undefined;
    if (userId) this.logger.debug(`Socket disconnected user=${userId} socket=${client.id}`);
  }

  @SubscribeMessage('notification:subscribe')
  handleSubscribe(@ConnectedSocket() client: Socket) {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Unauthorized');
    return { ok: true };
  }

  @SubscribeMessage('notification:unsubscribe')
  handleUnsubscribe(@ConnectedSocket() client: Socket) {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Unauthorized');
    return { ok: true };
  }

  @SubscribeMessage('notification:mark-read')
  async handleMarkRead(@ConnectedSocket() client: Socket, @MessageBody() body: { id?: string }) {
    const userId = client.data?.userId as string | undefined;
    if (!userId || !body?.id) throw new WsException('Unauthorized');
    try {
      return await this.notificationsService.markAsRead(userId, body.id);
    } catch (e) {
      throw new WsException(e instanceof Error ? e.message : 'Failed to mark read');
    }
  }

  @SubscribeMessage('notification:mark-all-read')
  async handleMarkAllRead(@ConnectedSocket() client: Socket) {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Unauthorized');
    try {
      return await this.notificationsService.markAllAsRead(userId);
    } catch (e) {
      throw new WsException(e instanceof Error ? e.message : 'Failed to mark all read');
    }
  }

  @SubscribeMessage('notification:dismiss')
  async handleDismiss(@ConnectedSocket() client: Socket, @MessageBody() body: { id?: string }) {
    const userId = client.data?.userId as string | undefined;
    if (!userId || !body?.id) throw new WsException('Unauthorized');
    try {
      return await this.notificationsService.dismiss(userId, body.id);
    } catch (e) {
      throw new WsException(e instanceof Error ? e.message : 'Failed to dismiss');
    }
  }
}
