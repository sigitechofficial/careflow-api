import {
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { EmployeeAppAuthGuard } from './guards/employee-app-auth.guard';
import { EmployeeNotificationInboxService } from '../notifications/employee-notification-inbox.service';

class EmployeeAppNotificationsQueryDto {
  @ApiPropertyOptional({
    description: 'The last id of the previous page (meta.nextCursor).',
  })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ default: 30, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/**
 * NT1: the carer's notification inbox (the Home bell). Only the signed-in carer's own rows.
 * `:id` accepts the row id or the push's `notificationId`.
 */
@ApiTags('Employee App Notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, EmployeeAppAuthGuard)
@Controller('employee-app/notifications')
export class EmployeeAppNotificationsController {
  constructor(private readonly inbox: EmployeeNotificationInboxService) {}

  @Get()
  @ApiOperation({
    summary:
      'My notifications, newest first: { items, nextCursor, unreadCount, retentionDays }',
  })
  list(
    @CurrentUser() user: RequestUser,
    @Query() query: EmployeeAppNotificationsQueryDto,
  ) {
    return this.inbox.list(user.employeeId!, query.cursor, query.limit);
  }

  @Get('unread-count')
  @ApiOperation({
    summary: 'How many of my notifications are unread (the bell badge)',
  })
  unreadCount(@CurrentUser() user: RequestUser) {
    return this.inbox.unreadCount(user.employeeId!);
  }

  @Patch('read-all')
  @ApiOperation({ summary: 'Mark all my notifications read' })
  readAll(@CurrentUser() user: RequestUser) {
    return this.inbox.markAllRead(user.employeeId!);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'One notification in full (an office message is here in full)',
  })
  get(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.inbox.get(user.employeeId!, id);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one notification read' })
  read(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.inbox.markRead(user.employeeId!, id);
  }
}
