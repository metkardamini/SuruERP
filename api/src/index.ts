import { buildApp } from './app.js';
import { config } from './lib/config.js';
import { startMailbox } from './lib/mailbox.js';

buildApp().listen(config.port, () => {
  console.log(`Suru ERP API listening on :${config.port}`);
  startMailbox(); // customer POs by email, when Gmail is set up on Render
});
