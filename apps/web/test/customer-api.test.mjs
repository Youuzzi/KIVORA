import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CustomerApiError, customerApiUrl } from '../lib/customer-api.ts';

describe('customer API client boundary', () => {
  it('builds versioned API paths without changing the configured API origin', () => {
    assert.equal(
      customerApiUrl('/auth/customer/session'),
      '/api/v1/auth/customer/session',
    );
    assert.equal(
      customerApiUrl('/organizations/current/content-entries?page=2&pageSize=20'),
      '/api/v1/organizations/current/content-entries?page=2&pageSize=20',
    );
  });

  it('rejects absolute, protocol-relative, traversal, encoded-separator, and fragment paths', () => {
    for (const path of [
      'https://attacker.invalid/api/v1/auth/customer/session',
      '//attacker.invalid/api/v1/auth/customer/session',
      '/../auth/customer/session',
      '/%2e%2e/auth/customer/session',
      '/content-entries/%2f..%2fother',
      '/auth/customer/session#fragment',
      '/auth\\customer\\session',
    ]) {
      assert.throws(() => customerApiUrl(path), TypeError, path);
    }
  });

  it('normalizes validation errors without exposing arbitrary response bodies', () => {
    const error = new CustomerApiError(422, {
      code: 'CONTENT_VALIDATION_FAILED',
      message: ['Title is required.', 'Slug is invalid.'],
      requestId: 'request-123',
    });

    assert.equal(error.status, 422);
    assert.equal(error.code, 'CONTENT_VALIDATION_FAILED');
    assert.equal(error.message, 'Title is required. Slug is invalid.');
    assert.equal(error.requestId, 'request-123');
  });
});
