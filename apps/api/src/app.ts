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
import { runModerationDeadlineCheck } from './lib/moderationAlerts';
import { runReminderTick } from './jobs/reminders';

const app = express();
app.use(
  cors({
    origin: env.corsOrigin === '*' ? true : env.corsOrigin,
    maxAge: 86400,
  })
);
app.use(express.json({ limit: '15mb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'myera-api' });
});

app.get('/', (_req, res) => {
  res.status(200).type('html').send('<!doctype html><html><body style="font-family:system-ui;padding:24px"><h1>My Era Rx API</h1><p>OK. <a href="/health">/health</a> · <a href="/legal/delete-account">Delete account</a> · <a href="/legal/delete-account#delete-data">Delete data</a></p></body></html>');
});

/** Scheduled jobs (no setInterval on serverless). Always require CRON_SECRET. */
function cron(name: string, run: () => Promise<unknown>): express.RequestHandler {
  return async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret) return res.status(503).json({ error: 'CRON_SECRET is not configured' });
    if ((req.headers.authorization || '') !== `Bearer ${secret}`) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    try {
      const result = await run();
      return res.json({ ok: true, ...(result && typeof result === 'object' ? result : {}) });
    } catch (e: any) {
      console.error(`[cron/${name}]`, e);
      return res.status(500).json({ error: e?.message || 'Cron failed' });
    }
  };
}
/** Vercel Cron, daily: announcements, plus the moderation check as a backstop. */
app.get('/admin/cron/reminders', cron('reminders', runReminderTick));
/** Every 30 minutes from .github/workflows/moderation-deadlines.yml. */
app.get('/admin/cron/moderation', cron('moderation', runModerationDeadlineCheck));

/** Public web account-deletion page (Google Play Data safety requirement). */
app.get('/legal/delete-account', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Delete your account or data | My Era Rx</title>
<meta name="description" content="How to delete your My Era Rx account or specific data. My Era Rx is operated by My Era RX LLC.">
<style>
  :root { --teal:#0F3D46; --ivory:#EDE3D5; --text:#1f2a2e; --muted:#5b6a6e; --line:#d9cfc1; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; color:var(--text); background:#faf7f2; line-height:1.6; }
  header { background:var(--teal); color:#fff; padding:28px 20px; }
  header .wrap { max-width:820px; margin:0 auto; }
  header h1 { margin:0 0 4px; font-size:28px; }
  header p { margin:0; opacity:.85; }
  main { max-width:820px; margin:0 auto; padding:24px 20px 60px; }
  h2 { color:var(--teal); font-size:20px; margin:32px 0 8px; padding-top:8px; border-top:1px solid var(--line); }
  ul, ol { padding-left:22px; }
  form { background:#fff; border:1px solid var(--line); border-radius:8px; padding:18px; margin:16px 0; }
  label { display:block; font-weight:600; margin:10px 0 4px; }
  input, textarea { width:100%; padding:10px; border:1px solid var(--line); border-radius:6px; font:inherit; }
  textarea { min-height:80px; }
  button { margin-top:14px; background:#b3261e; color:#fff; border:0; border-radius:6px; padding:12px 18px; font:inherit; font-weight:600; cursor:pointer; }
  .hint { color:var(--muted); font-size:14px; }
  .ok { color:#0a7; margin-top:12px; }
  .err { color:#b00; margin-top:12px; }
  a { color:var(--teal); }
  footer { max-width:820px; margin:0 auto; padding:0 20px 40px; color:var(--muted); font-size:14px; }
</style>
</head>
<body>
<header><div class="wrap">
  <h1>Delete your My Era Rx account or data</h1>
  <p>My Era Rx app · operated by My Era RX LLC</p>
</div></header>
<main>

<p>You can permanently delete your My Era Rx account and its data at any time. You can also delete specific data and keep your account.</p>

<h2 id="in-app">Option 1: Delete your account in the app (fastest)</h2>
<ol>
  <li>Open the My Era Rx app and sign in.</li>
  <li>Go to <strong>Me → Delete account</strong>.</li>
  <li>Confirm. You are signed out, and your account and data are removed from the app right away. Remaining copies are removed as described under "What we keep".</li>
</ol>

<h2 id="web">Option 2: Request deletion on the web</h2>
<p>Use this if you no longer have the app.</p>
<ol>
  <li>Enter the email address of your My Era Rx account below and select <strong>Request account deletion</strong>.</li>
  <li>We process verified deletion requests within 30 days.</li>
  <li>If you still have the app, you can also delete instantly under <strong>Me → Delete account</strong>.</li>
</ol>

<form id="f">
  <label for="email">Account email</label>
  <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@example.com">
  <label for="note">Note <span class="hint">(optional)</span></label>
  <textarea id="note" name="note"></textarea>
  <button type="submit">Request account deletion</button>
  <p id="msg" class="hint"></p>
</form>
<p class="hint">Can't receive email at that address? Contact <a href="mailto:Support@myerarx.com">Support@myerarx.com</a>.</p>

<h2 id="what-we-delete">What we delete</h2>
<ul>
  <li>Your account: name, email address, sign-in details, gender, units and profile photo</li>
  <li>Medication and dose logs, regimens and injection schedules</li>
  <li>Weight logs, body measurements, height and goals</li>
  <li>Food logs and calorie goal</li>
  <li>Progress photos</li>
  <li>Community posts, comments, likes and post photos (removed from the community)</li>
  <li>Device notification tokens and notification settings</li>
</ul>

<h2 id="what-we-keep">What we keep, and for how long</h2>
<ul>
  <li><strong>Deletion record:</strong> the email address and request dates, kept for 2 years to show the deletion was completed. It contains no health data.</li>
  <li><strong>Backups:</strong> database backups that contain your data are overwritten within 30 days of deletion.</li>
  <li><strong>Server logs:</strong> IP address and request logs are deleted within 30 days.</li>
  <li><strong>Legal requirements:</strong> if the law requires us to keep certain information, or we need it for a legal claim, we keep only that information, only for as long as it is needed.</li>
</ul>
<p>We don't keep your health or tracking data after these periods.</p>

<h2 id="delete-data">Delete specific data without deleting your account</h2>
<p>In the app:</p>
<ul>
  <li><strong>Food logs:</strong> Food → open a meal entry → Delete</li>
  <li><strong>Injection schedules:</strong> Me → Shot Days → open a schedule → Delete schedule</li>
  <li><strong>Community posts and comments:</strong> open your post or comment → Delete</li>
  <li><strong>Profile photo and details:</strong> Me → Edit profile</li>
</ul>
<p>By email (for <strong>progress photos, dose logs and regimens, weight logs and measurements</strong>, or anything else): send a request from your account's email address to <a href="mailto:Support@myerarx.com?subject=My%20Era%20Rx%20data%20deletion%20request">Support@myerarx.com</a> with the subject "My Era Rx data deletion request", saying which data to delete. We may need to verify your identity. We complete verified requests within 30 days.</p>

<h2 id="more">More information</h2>
<p>See our <a href="https://myerax-legal-rkf5.vercel.app/privacy/">Privacy Policy</a>. Questions: <a href="mailto:Support@myerarx.com">Support@myerarx.com</a><br>
My Era RX LLC, 7901 4th St N, Suite 300, St. Petersburg, FL 33702</p>

</main>
<footer>
  © 2026 My Era RX LLC · <a href="https://myerax-legal-rkf5.vercel.app/privacy/">Privacy Policy</a> · <a href="https://myerax-legal-rkf5.vercel.app/terms/">Terms of Use</a>
</footer>
<script>
  const form = document.getElementById('f');
  const msg = document.getElementById('msg');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.className = 'hint';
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

/** Legacy URL — data deletion is now a section on the account deletion page. */
app.get('/legal/delete-data', (_req, res) => {
  res.redirect(301, '/legal/delete-account#delete-data');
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
