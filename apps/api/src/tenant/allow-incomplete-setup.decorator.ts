import { SetMetadata } from '@nestjs/common';

export const ALLOW_INCOMPLETE_SETUP_KEY = 'ucms:allow-incomplete-setup';

/**
 * Marks the few routes an account may use while it is still forced to change its
 * password or to enrol MFA: profile, change password, MFA enrolment, logout.
 */
export const AllowIncompleteSetup = () => SetMetadata(ALLOW_INCOMPLETE_SETUP_KEY, true);
