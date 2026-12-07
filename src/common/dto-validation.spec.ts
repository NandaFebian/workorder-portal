import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { getMetadataStorage } from 'class-validator';
import { CreateWorkOrderDto } from 'src/work-order/dto/create-work-order.dto';
import { WorkOrderFilterDto } from 'src/work-order/dto/work-order-filter.dto';
import { CreateManualWorkOrderDto } from 'src/service/dto/create-manual-work-order.dto';
import { FormSubmissionBodyDto } from 'src/service-request/dto/form-submission-body.dto';

// Same options as app-setup.ts: properties without a class-validator decorator are dropped.
const pipe = new ValidationPipe({ whitelist: true, transform: true });
const asBody = (metatype: any) => ({ type: 'body' as const, metatype });
const asQuery = (metatype: any) => ({ type: 'query' as const, metatype });

const SRC = path.join(__dirname, '..');

function controllerFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return controllerFiles(full);
    return e.name.endsWith('.controller.ts') ? [full] : [];
  });
}

describe('Request DTO validation', () => {
  it('keeps the fields of a work order create request', async () => {
    const serviceId = '6a228729b265a11d8ca747c5';
    const serviceRequestId = '6a27fc466b3d62e70195bfc7';
    const out = await pipe.transform(
      { serviceId, serviceRequestId, companyId: 'forged', status: 'completed' },
      asBody(CreateWorkOrderDto),
    );
    expect(out).toEqual(
      expect.objectContaining({ serviceId, serviceRequestId }),
    );
    expect(out.companyId).toBeUndefined();
    expect(out.status).toBeUndefined();
  });

  it('rejects a work order create request without a valid serviceId', async () => {
    await expect(
      pipe.transform({ serviceId: 'x' }, asBody(CreateWorkOrderDto)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps work order list filters', async () => {
    const out = await pipe.transform(
      { status: 'approved', startDate: '2026-01-01', endDate: '2026-02-01' },
      asQuery(WorkOrderFilterDto),
    );
    expect(out.status).toBe('approved');
    expect(out.startDate).toBeInstanceOf(Date);
    expect(out.endDate).toBeInstanceOf(Date);
  });

  it('rejects an unknown work order status filter', async () => {
    await expect(
      pipe.transform({ status: 'in_progress' }, asQuery(WorkOrderFilterDto)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('drops forged fields from a manual work order request', async () => {
    const out = await pipe.transform(
      {
        serviceRequestId: '6a27fc466b3d62e70195bfc7',
        companyId: '6a228729b265a11d8ca747c5',
        status: 'completed',
        createdBy: '6a228729b265a11d8ca747c5',
      },
      asBody(CreateManualWorkOrderDto),
    );
    expect(out).toEqual({ serviceRequestId: '6a27fc466b3d62e70195bfc7' });
  });

  it('accepts a service request form submission flat, wrapped or empty', async () => {
    const item = {
      formId: '6a228552b265a11d8ca74720',
      fieldsData: [{ order: 1, value: 'ok' }],
    };
    const flat = await pipe.transform(item, asBody(FormSubmissionBodyDto));
    expect(flat).toEqual(expect.objectContaining(item));

    const wrapped = await pipe.transform(
      { submission: item },
      asBody(FormSubmissionBodyDto),
    );
    expect(wrapped.submission).toEqual(expect.objectContaining(item));

    const empty = await pipe.transform({}, asBody(FormSubmissionBodyDto));
    expect(empty.formId).toBeUndefined();
    expect(empty.submission).toBeUndefined();
  });

  it('rejects a service request form submission with a bad formId', async () => {
    await expect(
      pipe.transform(
        { formId: 'x', fieldsData: [] },
        asBody(FormSubmissionBodyDto),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // Guard against the bug class: a DTO class used as @Body/@Query with no
  // class-validator decorator arrives as {} because of `whitelist: true`.
  // A DTO listed here is empty on purpose; see the comment in its file.
  const INTENTIONALLY_EMPTY = new Set(['UpdateWorkOrderDto']);

  it('every DTO class used as @Body() or @Query() declares validation rules', () => {
    const storage = getMetadataStorage();
    const offenders: string[] = [];

    for (const file of controllerFiles(SRC)) {
      const source = fs.readFileSync(file, 'utf8');
      const typeNames = new Set(
        [...source.matchAll(/@(?:Body|Query)\(\)\s+\w+\??:\s*(\w+)/g)].map(
          (m) => m[1],
        ),
      );
      const mod = require(file);
      for (const name of typeNames) {
        if (['any', 'string', 'number', 'boolean', 'object'].includes(name)) {
          offenders.push(`${path.relative(SRC, file)}: raw ${name} body`);
          continue;
        }
        const imported = source.match(
          new RegExp(
            `import\\s*{[^}]*\\b${name}\\b[^}]*}\\s*from\\s*'([^']+)'`,
          ),
        );
        if (!imported) continue;
        const spec = imported[1].startsWith('src/')
          ? path.join(SRC, imported[1].slice(4))
          : path.resolve(path.dirname(file), imported[1]);
        const cls = require(spec)[name] ?? mod[name];
        const rules = storage.getTargetValidationMetadatas(
          cls,
          '',
          true,
          false,
        );
        if (rules.length === 0 && !INTENTIONALLY_EMPTY.has(name))
          offenders.push(`${path.relative(SRC, file)}: ${name}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
