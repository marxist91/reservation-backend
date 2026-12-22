const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

// Choix explicite de la base : jamais de repli silencieux pour cette suite.
if (process.env.MYSQL_TEST_DATABASE_CONFIRMED !== process.env.DB_TEST_NAME || !process.env.DB_TEST_NAME) {
  throw new Error('Définir DB_TEST_NAME et MYSQL_TEST_DATABASE_CONFIRMED avec le nom de la base de test autorisée.');
}
process.env.NODE_ENV = 'test';
process.env.AUDIT_ENABLED = 'false';
process.env.EMAIL_ENABLED = 'false';
process.env.JWT_SECRET = require('crypto').randomBytes(48).toString('hex');
