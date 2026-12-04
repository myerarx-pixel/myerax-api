import fs from 'fs';
import Module from 'module';
import path from 'path';

/** Ensure workspace package resolves inside the Vercel serverless bundle. */
function resolveShared(): string | null {
  const candidates = [
    path.join(__dirname, '../../../packages/shared/dist/index.js'),
    path.join(__dirname, '../../../packages/shared/src/index.ts'),
    path.join(__dirname, '../../node_modules/@myera/shared/dist/index.js'),
    path.join(__dirname, '../../../../node_modules/@myera/shared/dist/index.js'),
    path.join(process.cwd(), 'packages/shared/dist/index.js'),
    path.join(process.cwd(), 'node_modules/@myera/shared/dist/index.js'),
    path.join(process.cwd(), 'apps/api/node_modules/@myera/shared/dist/index.js'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const sharedEntry = resolveShared();
if (sharedEntry) {
  const orig = (Module as any)._resolveFilename;
  (Module as any)._resolveFilename = function (request: string, parent: any, ...rest: any[]) {
    if (request === '@myera/shared' || request.startsWith('@myera/shared/')) {
      if (request === '@myera/shared') return sharedEntry;
      // subpath e.g. @myera/shared/tokens
      const sub = request.replace('@myera/shared/', '');
      const base = path.dirname(sharedEntry);
      const asJs = path.join(base, `${sub}.js`);
      const asIdx = path.join(base, sub, 'index.js');
      if (fs.existsSync(asJs)) return asJs;
      if (fs.existsSync(asIdx)) return asIdx;
      return path.join(path.dirname(base), 'dist', `${sub}.js`);
    }
    return orig.call(this, request, parent, ...rest);
  };
} else {
  console.error('[api] @myera/shared not found in bundle. cwd=', process.cwd(), '__dirname=', __dirname);
}

let cached: any;

async function getApp() {
  if (!cached) {
    const mod = await import('../src/app');
    cached = mod.default;
  }
  return cached;
}

export default async function handler(req: any, res: any) {
  try {
    if (!sharedEntry) {
      return res.status(500).json({
        error: 'API boot failed',
        detail: '@myera/shared missing from serverless bundle',
        cwd: process.cwd(),
        dirname: __dirname,
      });
    }
    const app = await getApp();
    return app(req, res);
  } catch (err: any) {
    console.error('[api] boot/handler failed', err);
    if (res && typeof res.status === 'function') {
      return res.status(500).json({
        error: 'API boot failed',
        detail: String(err?.message || err),
      });
    }
    throw err;
  }
}
