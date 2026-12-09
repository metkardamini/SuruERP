import { buildApp } from './app.js';
import { config } from './lib/config.js';

buildApp().listen(config.port, () => console.log(`Suru ERP API listening on :${config.port}`));
