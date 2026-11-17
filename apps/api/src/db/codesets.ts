/**
 * Loads the code sets bundled with UCMS (OD-05, FR-CLN-011; migration 0014) into the shared
 * system catalog: system_code_system / system_code. Runs as the migrator role, right after
 * the migrations (pnpm db:migrate, the deploy's db-migrate job, the test harness).
 *
 * - The list is db/codesets/manifest.json; each set is a gzip TSV: code<TAB>display<TAB>leaf.
 * - Idempotent: a set@version already loaded with the same content (SHA-256 of the TSV) is
 *   skipped; only its name, publisher and licence note follow the manifest (e.g. once a
 *   licence is obtained). The same set@version with DIFFERENT content aborts — a released
 *   edition is never rewritten (diagnoses point at its codes); a new edition is a new version.
 * - Each set gets its own partial search indexes (WHERE system_id = …): trigram GIN for words,
 *   trigram GiST for the closest texts (KNN), and the code without case or dot. A clinic that
 *   codes with one set never reads another set's index.
 * - `current` follows the manifest: the version new codings use. Older versions stay.
 * - Each set loads in one transaction: a half-loaded set is never visible.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';
import { z } from 'zod';

const here = dirname(fileURLToPath(import.meta.url));
export const CODESETS_DIR = resolve(here, '../../db/codesets');

/**
 * The sets UCMS bundles (manifest keys). A clinic chooses among these with the configuration
 * clinical.bundled_code_sets; a new bundled set is added here and in the manifest.
 */
export const BUNDLED_CODE_SET_KEYS = ['icd10_who', 'icd10_cm', 'loinc_lab_orders'] as const;
export type BundledCodeSetKey = (typeof BUNDLED_CODE_SET_KEYS)[number];
/** The bundled sets a clinic can code diagnoses with (configuration clinical.bundled_code_sets). The others have their own use. */
export const CODING_SET_KEYS = ['icd10_who', 'icd10_cm'] as const;
export type CodingSetKey = (typeof CODING_SET_KEYS)[number];
export const BUNDLED_SET_KINDS = ['diagnosis', 'procedure', 'lab_order'] as const;

const ManifestSchema = z.object({
  sets: z
    .array(
      z.object({
        key: z.enum(BUNDLED_CODE_SET_KEYS),
        version: z.string().min(1).max(40),
        kind: z.enum(BUNDLED_SET_KINDS),
        name: z.string().min(1).max(200),
        publisher: z.string().min(1).max(200),
        licence: z.string().min(1).max(500),
        file: z.string().regex(/^[A-Za-z0-9._-]+\.tsv\.gz$/),
        current: z.boolean(),
      }),
    )
    .refine((s) => new Set(s.map((x) => `${x.key}@${x.version}`)).size === s.length, 'each set@version once')
    .refine((s) => s.every((x) => s.filter((y) => y.key === x.key && y.current).length === 1), 'exactly one current version per set'),
});
export type BundledSet = z.infer<typeof ManifestSchema>['sets'][number];

export function readManifest(dir = CODESETS_DIR): BundledSet[] {
  return ManifestSchema.parse(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).sets;
}

export interface BundledCode {
  code: string;
  display: string;
  leaf: boolean;
}

/** Parses one bundled TSV; throws on anything malformed (a bad release file must not half-load). */
export function parseCodeSetTsv(text: string, name = 'code set'): BundledCode[] {
  const out: BundledCode[] = [];
  const seen = new Set<string>();
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  lines.forEach((line, i) => {
    const parts = line.split('\t');
    const [code, display, leaf] = parts;
    if (parts.length !== 3 || !code || !display || (leaf !== '0' && leaf !== '1')) throw new Error(`${name}: line ${i + 1} is not code<TAB>display<TAB>0|1`);
    if (code.length > 40 || display.length > 500 || code !== code.trim() || display !== display.trim()) throw new Error(`${name}: line ${i + 1} has a code or text out of bounds`);
    if (seen.has(code)) throw new Error(`${name}: code ${code} appears twice`);
    seen.add(code);
    out.push({ code, display, leaf: leaf === '1' });
  });
  if (!out.length) throw new Error(`${name}: no codes`);
  return out;
}

export interface LoadResult {
  loaded: string[];
  skipped: string[];
}

const BATCH = 5000;

/** Index names for one set: derived from its id, so they never collide and never change. */
export function setIndexNames(systemId: string) {
  const tag = systemId.replace(/-/g, '').slice(0, 16);
  return { words: `system_code_${tag}_trgm`, near: `system_code_${tag}_knn`, code: `system_code_${tag}_code` };
}

async function ensureSetIndexes(client: pg.Client, systemId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/.test(systemId)) throw new Error(`unexpected id ${systemId}`);
  const n = setIndexNames(systemId);
  const where = `WHERE system_id = '${systemId}'`;
  await client.query(`CREATE INDEX IF NOT EXISTS ${n.words} ON system_code USING gin (search gin_trgm_ops) ${where}`);
  await client.query(`CREATE INDEX IF NOT EXISTS ${n.near} ON system_code USING gist (search gist_trgm_ops) ${where}`);
  await client.query(`CREATE INDEX IF NOT EXISTS ${n.code} ON system_code (replace(lower(code), '.', '') text_pattern_ops) ${where}`);
}

export async function loadBundledCodeSets(connectionString: string, opts: { log?: (m: string) => void; dir?: string; only?: string[] } = {}): Promise<LoadResult> {
  const log = opts.log ?? (() => {});
  const dir = opts.dir ?? CODESETS_DIR;
  const sets = readManifest(dir).filter((s) => !opts.only || opts.only.includes(s.key));
  const client = new pg.Client({ connectionString });
  await client.connect();
  const result: LoadResult = { loaded: [], skipped: [] };
  try {
    // One loader at a time (two deploy jobs started together).
    await client.query('SELECT pg_advisory_lock(727002)');
    for (const s of sets) {
      const label = `${s.key}@${s.version}`;
      const text = gunzipSync(readFileSync(join(dir, s.file))).toString('utf8');
      const sha = createHash('sha256').update(text).digest('hex');
      await client.query('BEGIN');
      try {
        const { rows } = await client.query<{ id: string; source_sha256: string; kind: string }>(
          'SELECT id, source_sha256, kind FROM system_code_system WHERE key = $1 AND version = $2 FOR UPDATE',
          [s.key, s.version],
        );
        if (rows[0] && (rows[0].source_sha256 !== sha || rows[0].kind !== s.kind)) {
          throw new Error(`Bundled code set ${label} was modified after being loaded (content or kind differs). Ship a new version instead.`);
        }
        if (rows[0]) {
          // Same content: only the description follows the manifest.
          await client.query(
            'UPDATE system_code_system SET name = $2, publisher = $3, licence = $4 WHERE id = $1 AND (name, publisher, licence) IS DISTINCT FROM ($2, $3, $4)',
            [rows[0].id, s.name, s.publisher, s.licence],
          );
          await ensureSetIndexes(client, rows[0].id);
          result.skipped.push(label);
        } else {
          const codes = parseCodeSetTsv(text, label);
          log(`loading code set ${label} (${codes.length} codes)`);
          const ins = await client.query<{ id: string }>(
            `INSERT INTO system_code_system (kind, key, name, version, publisher, licence, current, code_count, source_sha256)
             VALUES ($1, $2, $3, $4, $5, $6, false, $7, $8) RETURNING id`,
            [s.kind, s.key, s.name, s.version, s.publisher, s.licence, codes.length, sha],
          );
          const systemId = ins.rows[0]!.id;
          for (let i = 0; i < codes.length; i += BATCH) {
            const chunk = codes.slice(i, i + BATCH);
            await client.query(
              `INSERT INTO system_code (system_id, code, display, leaf)
               SELECT $1, c, d, l FROM unnest($2::text[], $3::text[], $4::boolean[]) AS t(c, d, l)`,
              [systemId, chunk.map((c) => c.code), chunk.map((c) => c.display), chunk.map((c) => c.leaf)],
            );
          }
          await ensureSetIndexes(client, systemId);
          result.loaded.push(label);
        }
        // `current` as the manifest says (two steps: the one-current index is not deferrable).
        if (s.current) {
          await client.query('UPDATE system_code_system SET current = false WHERE key = $1 AND version <> $2 AND current', [s.key, s.version]);
          await client.query('UPDATE system_code_system SET current = true WHERE key = $1 AND version = $2 AND NOT current', [s.key, s.version]);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
    // Fresh statistics, or the planner scans 100k codes instead of using the search indexes.
    if (result.loaded.length) await client.query('ANALYZE system_code_system, system_code');
    await client.query('SELECT pg_advisory_unlock(727002)');
  } finally {
    await client.end();
  }
  return result;
}
