import { migrate } from './migrate.js';
import { pool } from './pool.js';

migrate()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error('migration failed:', err);
    await pool.end();
    process.exit(1);
  });
