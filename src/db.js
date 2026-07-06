// Picks the storage backend automatically:
//  - If SUPABASE_URL + SUPABASE_SERVICE_KEY are set in .env -> Postgres via Supabase
//  - Otherwise -> local data/store.json (zero setup, good for dev/small servers)
//
// Every function on both backends has the exact same name/signature and
// returns/resolves to the exact same shape, so nothing else in the app
// needs to know or care which one is active. All call sites use `await`,
// which works fine whether the underlying function is sync or async.

const config = require('./config');

const useSupabase = !!(config.supabaseUrl && config.supabaseKey);

if (useSupabase) {
  console.log('[db] Using Supabase backend');
} else {
  console.log('[db] Using local data/store.json backend');
}

module.exports = useSupabase ? require('./db.supabase') : require('./db.local');
