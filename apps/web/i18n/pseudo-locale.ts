/**
 * Pseudo-localization (G-7 / NFR-012). The implementation lives in scripts/gen-pseudo.mjs,
 * which writes i18n/locales/pseudo.json before dev/build/test. Re-exported here for tests.
 */
export { pseudoize, pseudoizeMessages } from '../scripts/gen-pseudo.mjs';
export type Messages = { [k: string]: string | Messages };
