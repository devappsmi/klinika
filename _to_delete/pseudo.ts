// Generated at runtime from en.json — never hand-edit a pseudo-locale.
import en from './en.json';
import { pseudoizeMessages } from '../pseudo-locale';

export default defineI18nLocale(async () => pseudoizeMessages(en));
