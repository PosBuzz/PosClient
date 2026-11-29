import { createHash } from 'node:crypto';
import {
  signCloudinaryParams,
  stringToSign,
} from './cloudinary-signature.util';

describe('Cloudinary upload signature', () => {
  // Worked examples from https://cloudinary.com/documentation/authentication_signatures ("Manual signature generation")
  it('[BE-UPL-001] matches Cloudinary’s own worked example: timestamp alone, secret "abcd"', () => {
    expect(stringToSign({ timestamp: 1315060510 })).toBe(
      'timestamp=1315060510',
    );
    expect(signCloudinaryParams({ timestamp: 1315060510 }, 'abcd')).toBe(
      'a21ad0f63beb4de2e5575204b79ab90bffb02c10',
    );
  });

  it('[BE-UPL-002] matches Cloudinary’s second worked example: parameters are sorted by name, joined with &, and the secret is appended without a separator', () => {
    const params = {
      timestamp: 1315060510,
      public_id: 'sample_image',
      eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop',
    };
    expect(stringToSign(params)).toBe(
      'eager=w_400,h_300,c_pad|w_260,h_200,c_crop&public_id=sample_image&timestamp=1315060510',
    );
    expect(signCloudinaryParams(params, 'abcd')).toBe(
      'bfd09f95f331f558cbd1320e67aa8d488770583e',
    );
  });

  it('[BE-UPL-003] the signature is the SHA-1 hex of the sorted string plus the secret (SHA-256 on request), independent of the order the fields were given in', () => {
    const a = {
      timestamp: 1,
      folder: 'consumers/1/brand',
      allowed_formats: 'png',
    };
    const b = {
      allowed_formats: 'png',
      folder: 'consumers/1/brand',
      timestamp: 1,
    };
    const expected = createHash('sha1')
      .update('allowed_formats=png&folder=consumers/1/brand&timestamp=1s3cret')
      .digest('hex');
    expect(signCloudinaryParams(a, 's3cret')).toBe(expected);
    expect(signCloudinaryParams(b, 's3cret')).toBe(expected);
    expect(signCloudinaryParams(a, 's3cret', 'sha256')).toBe(
      createHash('sha256')
        .update(
          'allowed_formats=png&folder=consumers/1/brand&timestamp=1s3cret',
        )
        .digest('hex'),
    );
    // another secret or another value gives another signature
    expect(signCloudinaryParams(a, 'other')).not.toBe(expected);
    expect(
      signCloudinaryParams({ ...a, folder: 'consumers/2/brand' }, 's3cret'),
    ).not.toBe(expected);
  });

  it('[BE-UPL-004] empty values are left out of the string, as Cloudinary leaves out parameters that are not sent', () => {
    expect(stringToSign({ timestamp: 5, folder: '' })).toBe('timestamp=5');
  });
});
