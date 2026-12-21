import { BadRequestException } from '@nestjs/common';
import { mkdtempSync, existsSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { EmployeeAppDocumentsService } from './employee-app-documents.service';

/** CARER_DOCUMENT_TYPE_REQUIRED: carers choose a document type when uploading (default yes). */
describe('carer document upload: document type (CARER_DOCUMENT_TYPE_REQUIRED)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'carer-doc-'));

  function build(opts: { setting?: 'YES' | 'NO'; activeTypes?: number }) {
    const { setting = 'YES', activeTypes = 3 } = opts;
    const types = Array.from({ length: activeTypes }, (_, i) => ({ id: `type-${i}`, name: `Abeeha type ${i}` }));
    const prisma = {
      complianceType: {
        findMany: jest.fn().mockResolvedValue(types),
        count: jest.fn().mockResolvedValue(activeTypes),
        findFirst: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(types.find((t) => t.id === where.id) ?? null),
        ),
      },
      employee: { findFirst: jest.fn().mockResolvedValue(null) },
      userRole: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const documents = {
      create: jest.fn().mockResolvedValue({
        data: { id: 'doc', name: 'Abeeha DBS', uploadedDate: new Date('2026-12-21T10:00:00Z') },
      }),
    };
    const carePolicies = { value: jest.fn().mockResolvedValue(setting) };
    const service = new EmployeeAppDocumentsService(
      prisma as never,
      documents as never,
      { notifyUsers: jest.fn() } as never,
      { approversTold: jest.fn().mockResolvedValue([]) } as never,
      carePolicies as never,
    );
    return { service, documents, carePolicies };
  }

  function file() {
    const path = join(dir, `${Math.random()}.pdf`);
    writeFileSync(path, 'pdf');
    return { path, filename: 'stored.pdf', originalname: 'dbs.pdf', mimetype: 'application/pdf', size: 3 } as Express.Multer.File;
  }

  const upload = (service: EmployeeAppDocumentsService, f: Express.Multer.File, complianceTypeId?: string) =>
    service.upload({ portalAccountId: 'portal', employeeId: 'abeeha', file: f, name: 'Abeeha DBS', complianceTypeId });

  it('Yes: refused without a type, and the stored file is removed', async () => {
    const { service, documents, carePolicies } = build({ setting: 'YES' });
    const f = file();
    await expect(upload(service, f)).rejects.toThrow(new BadRequestException('Choose a document type.'));
    expect(carePolicies.value).toHaveBeenCalledWith('CARER_DOCUMENT_TYPE_REQUIRED', {});
    expect(documents.create).not.toHaveBeenCalled();
    expect(existsSync(f.path)).toBe(false);
  });

  it('Yes: accepted with a type, and the file is kept', async () => {
    const { service, documents } = build({ setting: 'YES' });
    const f = file();
    await expect(upload(service, f, 'type-1')).resolves.toMatchObject({ id: 'doc' });
    expect(documents.create).toHaveBeenCalledWith(
      expect.objectContaining({ dto: expect.objectContaining({ complianceTypeId: 'type-1' }) as unknown }),
    );
    expect(existsSync(f.path)).toBe(true);
  });

  it('No: accepted without a type', async () => {
    const { service, documents } = build({ setting: 'NO' });
    await expect(upload(service, file())).resolves.toMatchObject({ id: 'doc' });
    expect(documents.create).toHaveBeenCalledTimes(1);
  });

  it('not required while there are no active document types', async () => {
    const { service, documents } = build({ setting: 'YES', activeTypes: 0 });
    await expect(upload(service, file())).resolves.toMatchObject({ id: 'doc' });
    expect(documents.create).toHaveBeenCalledTimes(1);
  });

  it('a type that is no longer available is refused, and the file removed', async () => {
    const { service } = build({ setting: 'NO' });
    const f = file();
    await expect(upload(service, f, 'gone')).rejects.toThrow('That document type is no longer available.');
    expect(existsSync(f.path)).toBe(false);
  });

  it.each([
    ['YES', 3, true],
    ['NO', 3, false],
    ['YES', 0, false],
  ] as const)('document types: setting %s with %i active types → typeRequired %s', async (setting, activeTypes, required) => {
    const { service } = build({ setting, activeTypes });
    const res = await service.documentTypes();
    expect(res).toEqual({ data: expect.any(Array) as unknown, typeRequired: required });
    expect(res.data).toHaveLength(activeTypes);
  });
});
