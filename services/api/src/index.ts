import { EnvironmentConfig, logger, Service } from '@microrealestate/common';
import { fileURLToPath } from 'url';
import type { Application } from 'express';
import i18n from 'i18n';
import { startLeaseExpiryCron } from './jobs/leaseExpiryScanner.js';
import { startTelegramInboxCron } from './jobs/telegramInboxScanner.js';
import migratedb from '../scripts/migration.js';
import path from 'path';
import { restoreDB } from '../scripts/dbbackup.js';
import routes from './routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

i18n.configure({
  locales: ['en', 'fr-FR', 'pt-BR', 'de-DE', 'es-CO', 'el'],
  directory: path.join(__dirname, 'locales'),
  updateFiles: false
});

async function onStartUp(application: Application) {
  const { RESTORE_DB } = Service.getInstance().envConfig.getValues();
  if (RESTORE_DB) {
    logger.debug('restoring database from backup');
    await restoreDB();
    logger.debug('database restored');
  }

  await migratedb();

  application.use(routes());

  // Lease-expiry scanner — hourly tick, body runs at most once per UTC day.
  // .unref()'d so it never blocks shutdown. See jobs/leaseExpiryScanner.ts
  // for the full debounce / window logic.
  startLeaseExpiryCron();

  // Telegram bill inbox — a loop of long polls of each configured realm's bot for
  // photo/document bills; parsed items land in the notification bell.
  // See jobs/telegramInboxScanner.ts.
  startTelegramInboxCron();
}

async function Main() {
  let service: ReturnType<typeof Service.getInstance> | undefined;
  try {
    service = Service.getInstance(
      new EnvironmentConfig({
        DEMO_MODE: process.env.DEMO_MODE
          ? process.env.DEMO_MODE.toLowerCase() === 'true'
          : undefined,
        RESTORE_DB: process.env.RESTORE_DB
          ? process.env.RESTORE_DB.toLowerCase() === 'true'
          : undefined,
        EMAILER_URL: process.env.EMAILER_URL || 'http://localhost:8083/emailer',
        PDFGENERATOR_URL:
          process.env.PDFGENERATOR_URL || 'http://localhost:8082/pdfgenerator'
      })
    );

    await service.init({
      name: 'api',
      useMongo: true,
      useRedis: true,
      useAxios: true,
      onStartUp
    });
    await service.startUp();
  } catch (err) {
    logger.error(err);
    service?.shutDown(1);
  }
}

Main();
