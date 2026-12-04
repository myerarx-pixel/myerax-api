import express from 'express';
import cors from 'cors';
import { env } from './env';
import authRoutes from './routes/auth';
import profileRoutes from './routes/profile';
import doseRoutes from './routes/doses';
import weightRoutes from './routes/weights';
import measurementRoutes from './routes/measurements';
import pushRoutes from './routes/push';
import uploadRoutes from './routes/uploads';
import photoRoutes from './routes/photos';
import foodRoutes from './routes/food';
import communityRoutes from './routes/community';
import shotScheduleRoutes from './routes/shotSchedule';
import injectionScheduleRoutes from './routes/injectionSchedules';
import announcementRoutes from './routes/announcements';
import accountRoutes from './routes/account';
import adminRoutes from './routes/admin';
import { runReminderTick } from './jobs/reminders';

const app = express();
app.use(cors({ origin: env.corsOrigin === '*' ? true : env.corsOrigin }));
app.use(express.json({ limit: '15mb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'myera-api' });
});

app.get('/', (_req, res) => {
  res.status(200).type('html').send('<!doctype html><html><body style="font-family:system-ui;padding:24px"><h1>My Era-RX API</h1><p>OK. <a href="/health">/health</a> · <a href="/legal/delete-account">Delete account</a></p></body></html>');
});

/** Vercel Cron (and manual) — no setInterval on serverless. Always requires CRON_SECRET. */
app.get('/admin/cron/reminders', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return res.status(503).json({ error: 'CRON_SECRET is not configured' });
  }
  const auth = req.headers.authorization || '';
  if (auth !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    await runReminderTick();
    res.json({ ok: true });
  } catch (e: any) {
    console.error('[cron/reminders]', e);
    res.status(500).json({ error: e?.message || 'Cron failed' });
  }
});

/** Public web account-deletion page (Google Play Data safety requirement). */
app.get('/legal/delete-account', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Delete your My Era-RX account</title>
  <style>
    body { font-family: Georgia, serif; max-width: 640px; margin: 40px auto; padding: 0 16px; color: #142628; line-height: 1.55; }
    h1 { font-size: 1.6rem; }
    .card { border: 1px solid #ccd; border-radius: 12px; padding: 16px; background: #fafafa; }
    label { display: block; font-weight: 600; margin-top: 12px; }
    input, textarea { width: 100%; padding: 10px; margin-top: 6px; box-sizing: border-box; }
    button { margin-top: 16px; background: #0F3D46; color: #fff; border: 0; padding: 12px 16px; border-radius: 10px; font-weight: 600; cursor: pointer; }
    .ok { color: #0a7; margin-top: 12px; }
    .err { color: #b00; margin-top: 12px; }
    .muted { color: #556; font-size: 0.95rem; }
  </style>
</head>
<body>
  <h1>Delete your My Era-RX account</h1>
  <p>You can permanently delete your account and associated personal data.</p>
  <ul>
    <li><strong>In the app (fastest):</strong> open <em>Me → Delete account</em>.</li>
    <li><strong>Without the app:</strong> submit the form below. We process web requests as soon as possible.</li>
  </ul>
  <div class="card">
    <form id="f">
      <label for="email">Account email</label>
      <input id="email" name="email" type="email" required placeholder="you@example.com" />
      <label for="note">Optional note</label>
      <textarea id="note" name="note" rows="3" placeholder="Anything we should know"></textarea>
      <button type="submit">Request account deletion</button>
      <p id="msg" class="muted"></p>
    </form>
  </div>
  <p class="muted">Deletion removes your profile, tracking data, community posts/comments, and associated photos. Some limited records may be retained where required for security or law.</p>
  <script>
    const form = document.getElementById('f');
    const msg = document.getElementById('msg');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.className = 'muted';
      msg.textContent = 'Sending…';
      try {
        const res = await fetch('/account/deletion-request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: document.getElementById('email').value,
            note: document.getElementById('note').value || undefined,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Request failed');
        msg.className = 'ok';
        msg.textContent = json.message || 'Request received.';
        form.reset();
      } catch (err) {
        msg.className = 'err';
        msg.textContent = err.message || String(err);
      }
    });
  </script>
</body>
</html>`);
});

app.use('/auth', authRoutes);
app.use('/me', profileRoutes);
app.use('/doses', doseRoutes);
app.use('/weights', weightRoutes);
app.use('/measurements', measurementRoutes);
app.use('/push', pushRoutes);
app.use('/uploads', uploadRoutes);
app.use('/photos', photoRoutes);
app.use('/food', foodRoutes);
app.use('/community', communityRoutes);
app.use('/shot-schedule', shotScheduleRoutes);
app.use('/injection-schedules', injectionScheduleRoutes);
app.use('/announcements', announcementRoutes);
app.use('/account', accountRoutes);
app.use('/admin', adminRoutes);

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Server error' });
});

export default app;
