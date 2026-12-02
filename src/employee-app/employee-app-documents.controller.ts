import { Body, Controller, Get, Post, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import type { Request } from 'express';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { EmployeeAppAuthGuard } from './guards/employee-app-auth.guard';
import { EmployeeAppDocumentsService } from './employee-app-documents.service';

// Same folder, size and file types as the office upload (employees/:id/documents).
const UPLOAD_ROOT = join(process.cwd(), 'uploads', 'employees', 'documents');
const ALLOWED_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

export class UploadMyDocumentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ description: 'Compliance type (same list as the office uses)' })
  @IsOptional()
  @IsUUID()
  complianceTypeId?: string;
}

/** Carer app: upload own documents and list the document types (1 Dec 2026). */
@ApiTags('Employee App Documents')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, EmployeeAppAuthGuard)
@Controller('employee-app/me')
export class EmployeeAppDocumentsController {
  constructor(private readonly service: EmployeeAppDocumentsService) {}

  @Get('document-types')
  @ApiOperation({ summary: 'Document types I can choose when uploading' })
  documentTypes() {
    return this.service.documentTypes();
  }

  @Post('documents')
  @ApiOperation({ summary: 'Upload one of my documents (shows on my office Documents record)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          if (!existsSync(UPLOAD_ROOT)) mkdirSync(UPLOAD_ROOT, { recursive: true });
          cb(null, UPLOAD_ROOT);
        },
        filename: (_req, file, cb) => {
          const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
          cb(null, `${unique}${extname(file.originalname)}`);
        },
      }),
      limits: { fileSize: 10 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => cb(null, ALLOWED_TYPES.includes(file.mimetype)),
    }),
  )
  upload(
    @CurrentUser() user: RequestUser,
    @Body() dto: UploadMyDocumentDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: Request,
  ) {
    const meta = getRequestAuditMeta(req);
    return this.service.upload({
      portalAccountId: user.id,
      employeeId: user.employeeId!,
      file,
      name: dto.name,
      description: dto.description,
      complianceTypeId: dto.complianceTypeId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
  }
}
