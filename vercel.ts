import {
  buildProductionSecurityHeaders,
  type SecurityHeaderEntry,
} from './api/_lib/securityHeaders.js';

export interface VercelHeaderRule {
  source: string;
  headers: SecurityHeaderEntry[];
}

export interface VercelRewriteRule {
  source: string;
  destination: string;
}

export interface VercelConfig {
  framework: 'vite';
  buildCommand: string;
  outputDirectory: string;
  headers: VercelHeaderRule[];
  rewrites: VercelRewriteRule[];
}

export function buildVercelConfig(
  env: Record<string, string | undefined> = process.env
): VercelConfig {
  const globalSecurityHeaders = buildProductionSecurityHeaders({
    isHttps: true,
    isAiStudioPreview: false,
    env,
  });

  return {
    framework: 'vite',
    buildCommand: 'npm run build',
    outputDirectory: 'dist',
    headers: [
      {
        source: '/(.*)',
        headers: globalSecurityHeaders,
      },
      {
        source: '/api/(.*)',
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'Pragma', value: 'no-cache' },
        ],
      },
    ],
    rewrites: [
      {
        source: '/api/session',
        destination: '/api/proxy?__route=session',
      },
      {
        source: '/api/health',
        destination: '/api/proxy?__route=health',
      },
      {
        source: '/api/provider/(.*)',
        destination: '/api/proxy?__proxy_path=$1',
      },
      {
        source: '/api/ld/(.*)',
        destination: '/api/proxy?__proxy_path=$1',
      },
      {
        source: '/((?!api/).*)',
        destination: '/index.html',
      },
    ],
  };
}

export const config: VercelConfig = buildVercelConfig(process.env);
