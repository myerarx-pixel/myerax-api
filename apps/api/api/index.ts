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
