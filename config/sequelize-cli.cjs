const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const shared = {
  dialect: 'mysql',
  timezone: '+00:00',
  logging: false,
  dialectOptions: { connectTimeout: 3000, enableKeepAlive: true },
  pool: {
    max: 5,
    min: 0,
    acquire: 5000,
    idle: 10000,
  },
  define: {
    timestamps: true,
    underscored: true,
    freezeTableName: true,
  },
};

const socketOptions = process.env.DB_SOCKET
  ? { dialectOptions: { ...shared.dialectOptions, socketPath: process.env.DB_SOCKET } }
  : {};

const production = process.env.DATABASE_URL
  ? {
      ...shared,
      use_env_variable: 'DATABASE_URL',
    }
  : {
      ...shared,
      ...socketOptions,
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      host: process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || 3306),
    };

module.exports = {
  development: {
    ...shared,
    ...socketOptions,
    username: process.env.DB_USERNAME || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'reservation_salles',
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
  },
  test: {
    ...shared,
    ...socketOptions,
    username: process.env.DB_TEST_USERNAME || process.env.DB_USERNAME || 'root',
    password: process.env.DB_TEST_PASSWORD || process.env.DB_PASSWORD || '',
    database: process.env.DB_TEST_NAME || 'reservation_salles_test',
    host: process.env.DB_TEST_HOST || process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_TEST_PORT || process.env.DB_PORT || 3306),
  },
  production,
};
