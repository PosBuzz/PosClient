import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(process.cwd(), './'),
  reactStrictMode: true,
  poweredByHeader: false,
  // `next dev` would otherwise write an AGENTS.md into this folder
  agentRules: false,
  // Every visitor and crawler gets title, description and canonical in <head>, not streamed in later
  htmlLimitedBots: /.*/,
  // Development shops live on *.localhost (PLAN 27.2)
  allowedDevOrigins: ['*.localhost'],
  // A small build needs few workers; this also keeps CI and laptops calm
  experimental: { cpus: 4 },
  typescript: { tsconfigPath: 'tsconfig.build.json' },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
