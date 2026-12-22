const withDevelopmentDetails = (payload, error, key = 'details') => {
  if (process.env.NODE_ENV !== 'development' || !error) return payload;

  const message = error instanceof Error ? error.message : String(error);
  return { ...payload, [key]: message };
};

module.exports = { withDevelopmentDetails };
