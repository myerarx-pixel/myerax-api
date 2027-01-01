import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    console.warn(`[env] Missing ${name} — set it in .env for full functionality`);
    return '';
  }
  return value;
}

function emailList(raw: string | undefined): string[] {
  return (raw || '').split(',').map((v) => v.trim()).filter(Boolean);
}

export const env = {
  port: Number(process.env.API_PORT || 3001),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  supabaseUrl: required('SUPABASE_URL', process.env.EXPO_PUBLIC_SUPABASE_URL),
  supabaseServiceKey: required('SUPABASE_SERVICE_ROLE_KEY'),
  supabaseAnonKey: required('SUPABASE_ANON_KEY', process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY),
  cloudinaryCloudName: required('CLOUDINARY_CLOUD_NAME'),
  cloudinaryApiKey: required('CLOUDINARY_API_KEY'),
  cloudinaryApiSecret: required('CLOUDINARY_API_SECRET'),
  usdaFdcApiKey: process.env.USDA_FDC_API_KEY || '',
  // Moderation alerts. Push to admin accounts always runs; email and webhook are optional extras.
  adminUrl: process.env.ADMIN_URL || '',
  moderationWebhookUrl: process.env.MODERATION_WEBHOOK_URL || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  moderationEmailFrom: process.env.MODERATION_EMAIL_FROM || '',
  moderationEmails: emailList(process.env.MODERATION_ALERT_EMAILS),
  moderationEscalationEmails: emailList(process.env.MODERATION_ESCALATION_EMAILS),
};
