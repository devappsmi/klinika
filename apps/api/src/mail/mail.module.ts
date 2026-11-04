import { Global, Module } from '@nestjs/common';
import { MailDispatcher } from './mail-dispatcher.service.js';
import { PlatformMailer } from './platform-mailer.service.js';

@Global()
@Module({ providers: [PlatformMailer, MailDispatcher], exports: [PlatformMailer, MailDispatcher] })
export class MailModule {}
