import { validateEnv } from './env.validation';

const valid = {
  MONGO_URI: 'mongodb://localhost:27017/test',
  JWT_SECRET: 'a-real-secret',
  ENCRYPTION_KEY: 'a-real-key',
};

describe('validateEnv', () => {
  it('accepts a complete config', () => {
    expect(validateEnv(valid)).toEqual(valid);
  });

  it.each(['MONGO_URI', 'JWT_SECRET', 'ENCRYPTION_KEY'])(
    'refuses to boot when %s is missing or blank',
    (key) => {
      expect(() => validateEnv({ ...valid, [key]: undefined })).toThrow(key);
      expect(() => validateEnv({ ...valid, [key]: '  ' })).toThrow(key);
    },
  );
});
