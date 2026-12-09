// Runs the real API against the in-memory database, for browser tests of the React app.
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

setDbFactory(makeFakeDb().factory);
const port = Number(process.env.PORT ?? 8787);
buildApp().listen(port, () => console.log(`fake-db API on :${port}`));
