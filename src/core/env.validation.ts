const REQUIRED = ['MONGO_URI', 'JWT_SECRET', 'ENCRYPTION_KEY'] as const;

/**
 * Runs once at boot via ConfigModule. A missing secret stops the app instead of
 * silently falling back to a value that is public in the repository.
 */
export function validateEnv(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const missing = REQUIRED.filter((key) => {
    const value = config[key];
    return typeof value !== 'string' || !value.trim();
  });
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}`,
    );
  }
  return config;
}
