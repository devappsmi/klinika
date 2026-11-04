import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Algorithm, hash, verify } from '@node-rs/argon2';

/**
 * argon2id cost parameters — DECISION (ticket 86ez01hny AC-1), recorded here:
 *   memory 64 MiB · 3 iterations · parallelism 1  (OWASP 2024 "first recommended" tier)
 * Raising them later needs no migration: the PHC string carries m/t/p, and
 * `needsRehash()` makes the service re-hash on the next successful login.
 */
export const ARGON2_PARAMS = { memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;

/** Verified against a real hash of a random string so "user not found" takes as long as a wrong password. */
const DUMMY_HASH_PROMISE = hash('ucms-dummy-password-for-constant-time', { ...ARGON2_PARAMS, algorithm: Algorithm.Argon2id });

export interface PasswordPolicy {
  minPasswordLength: number;
  breachedPasswordCheck: boolean;
}

export type PasswordProblem = 'too_short' | 'too_long' | 'too_common' | 'contains_email' | 'breached';

@Injectable()
export class PasswordService {
  private readonly log = new Logger('password');
  private readonly hibpEnabled = process.env.HIBP_CHECK === 'on';

  async hash(plain: string): Promise<string> {
    return hash(plain, { ...ARGON2_PARAMS, algorithm: Algorithm.Argon2id });
  }

  async verify(storedHash: string, plain: string): Promise<boolean> {
    try {
      return await verify(storedHash, plain);
    } catch {
      return false;
    }
  }

  /** Burn the same CPU as a real verification when there is no user to verify against. */
  async verifyDummy(plain: string): Promise<void> {
    await verify(await DUMMY_HASH_PROMISE, plain).catch(() => false);
  }

  needsRehash(storedHash: string): boolean {
    const m = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(storedHash);
    if (!m) return true; // not argon2id, or unparseable → upgrade
    const [, mem, time, par] = m;
    return Number(mem) < ARGON2_PARAMS.memoryCost || Number(time) < ARGON2_PARAMS.timeCost || Number(par) < ARGON2_PARAMS.parallelism;
  }

  /**
   * Policy check. Returns the list of problems (empty = acceptable).
   * The breached-password check uses the HIBP k-anonymity range API (5-char prefix only
   * leaves the server) and FAILS OPEN on network trouble: an unreachable third party must
   * not block a clinic from resetting a password. Enabled with HIBP_CHECK=on.
   */
  async validate(plain: string, policy: PasswordPolicy, context: { email?: string } = {}): Promise<PasswordProblem[]> {
    const problems: PasswordProblem[] = [];
    if (plain.length < policy.minPasswordLength) problems.push('too_short');
    if (plain.length > 256) problems.push('too_long');
    if (COMMON.has(plain.toLowerCase())) problems.push('too_common');
    if (context.email) {
      const local = context.email.split('@')[0]?.toLowerCase() ?? '';
      if (local.length >= 4 && plain.toLowerCase().includes(local)) problems.push('contains_email');
    }
    if (problems.length === 0 && policy.breachedPasswordCheck && this.hibpEnabled) {
      if (await this.isBreached(plain)) problems.push('breached');
    }
    return problems;
  }

  private async isBreached(plain: string): Promise<boolean> {
    const sha1 = createHash('sha1').update(plain, 'utf8').digest('hex').toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
        headers: { 'Add-Padding': 'true', 'User-Agent': 'ucms-api' },
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (!res.ok) return false;
      const body = await res.text();
      return body.split('\n').some((line) => line.startsWith(suffix));
    } catch (e) {
      this.log.warn({ event: 'hibp.unavailable' }, `HIBP check skipped: ${(e as Error).message}`);
      return false;
    }
  }
}

// A small deny-list of the most common passwords; HIBP does the heavy lifting when enabled.
const COMMON = new Set([
  'password', 'password1', 'password123', '123456789012', 'qwertyuiop12', 'administrator', 'welcome12345',
  'changeme1234', 'letmein12345', 'clinic123456', 'ucmsucmsucms', 'passw0rd1234', 'iloveyou1234',
]);
