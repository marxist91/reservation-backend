const JWT_ISSUER = "reservation-backend";
const JWT_AUDIENCE = "reservation-app";
const JWT_ALGORITHM = "HS256";
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "8h";
const MINIMUM_SECRET_LENGTH = 32;

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error("JWT_SECRET est obligatoire");
  }

  if (process.env.NODE_ENV === "production" && secret.length < MINIMUM_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET doit contenir au moins ${MINIMUM_SECRET_LENGTH} caractères en production`);
  }

  return secret;
};

const assertJwtConfiguration = () => {
  const secret = getJwtSecret();

  if (process.env.NODE_ENV !== "production" && secret.length < MINIMUM_SECRET_LENGTH) {
    console.warn(`⚠️ JWT_SECRET devrait contenir au moins ${MINIMUM_SECRET_LENGTH} caractères`);
  }
};

const getJwtSignOptions = (userId) => ({
  algorithm: JWT_ALGORITHM,
  audience: JWT_AUDIENCE,
  issuer: JWT_ISSUER,
  expiresIn: JWT_EXPIRES_IN,
  subject: String(userId),
  jwtid: require("crypto").randomUUID()
});

const JWT_VERIFY_OPTIONS = {
  algorithms: [JWT_ALGORITHM],
  audience: JWT_AUDIENCE,
  issuer: JWT_ISSUER
};

module.exports = {
  JWT_AUDIENCE,
  JWT_ISSUER,
  JWT_EXPIRES_IN,
  JWT_VERIFY_OPTIONS,
  assertJwtConfiguration,
  getJwtSecret,
  getJwtSignOptions
};
