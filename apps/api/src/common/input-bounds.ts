import { PayloadTooLargeException } from '@nestjs/common';
import type { ZodError } from 'zod';

/**
 * Structural limits applied to every request value BEFORE schema validation.
 *
 * Why: zod (3.x, and 4.x before 4.6.6 — GHSA-mrhx-c7xc-m3w5) validates every element of an
 * array and records one issue per failing element, even after `.max()` has already failed.
 * One 1 MiB body of `[1,1,1,…]` (~524k elements) cost 171 MiB of heap and ~0.7 s of CPU in a
 * measurement, so a handful of concurrent requests could take the API down. Rejecting
 * oversized structure up front makes the cost of a hostile body proportional to its size
 * again, whatever the schema or the zod version.
 *
 * The largest legitimate list is the disposable-domain import (5 000 entries).
 */
export const INPUT_LIMITS = { maxArrayItems: 5_000, maxTotalArrayItems: 20_000, maxDepth: 32, maxReportedIssues: 50 } as const;

export function assertInputBounds(value: unknown, limits = INPUT_LIMITS): void {
  let total = 0;
  const stack: Array<{ v: unknown; depth: number; path: string }> = [{ v: value, depth: 0, path: '' }];
  while (stack.length) {
    const { v, depth, path } = stack.pop()!;
    if (v === null || typeof v !== 'object') continue;
    if (depth > limits.maxDepth) tooLarge(`nesting deeper than ${limits.maxDepth}`, path);
    if (Array.isArray(v)) {
      if (v.length > limits.maxArrayItems) tooLarge(`list longer than ${limits.maxArrayItems} items`, path);
      total += v.length;
      if (total > limits.maxTotalArrayItems) tooLarge(`more than ${limits.maxTotalArrayItems} list items in total`, path);
      for (let i = 0; i < v.length; i++) if (v[i] !== null && typeof v[i] === 'object') stack.push({ v: v[i], depth: depth + 1, path: `${path}${path ? '.' : ''}${i}` });
    } else {
      for (const [k, child] of Object.entries(v)) if (child !== null && typeof child === 'object') stack.push({ v: child, depth: depth + 1, path: `${path}${path ? '.' : ''}${k}` });
    }
  }
}

function tooLarge(reason: string, path: string): never {
  throw new PayloadTooLargeException({ code: 'INPUT_TOO_LARGE', message: `Request rejected: ${reason}`, path: path || undefined });
}

/** Issues returned to the client — capped, so an error response can never be the amplifier. */
export function clientIssues(error: ZodError, max: number = INPUT_LIMITS.maxReportedIssues) {
  const issues = error.issues.slice(0, max).map((i) => ({ path: i.path.join('.'), message: i.message }));
  return error.issues.length > max ? { issues, issuesTruncated: error.issues.length - max } : { issues };
}
