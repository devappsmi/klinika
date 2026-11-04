import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import type { ZodType, ZodTypeDef } from 'zod';
import { assertInputBounds, clientIssues } from './input-bounds.js';

@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  /** Any schema whose OUTPUT is T (its input may differ: a date string becomes a Date). */
  constructor(private readonly schema: ZodType<T, ZodTypeDef, unknown>) {}

  transform(value: unknown): T {
    assertInputBounds(value);
    const r = this.schema.safeParse(value);
    if (!r.success) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Request validation failed', ...clientIssues(r.error) });
    }
    return r.data;
  }
}
