import dotenv from 'dotenv';

dotenv.config();

export interface ServerConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseSecretKey: string;
  geminiApiKey: string;
  supabaseConfigured: boolean;
  geminiConfigured: boolean;
  siteUrl: string;
  port: number;
}

export function getServerConfig(): ServerConfig {
  const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const supabasePublishableKey = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '').trim();
  const supabaseSecretKey = (process.env.SUPABASE_SECRET_KEY || '').trim();
  const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();

  const supabaseConfigured = Boolean(
    supabaseUrl &&
      supabasePublishableKey &&
      supabaseSecretKey &&
      supabaseUrl.startsWith('http'),
  );

  const geminiConfigured = Boolean(geminiApiKey && geminiApiKey.length > 8);

  const siteUrl = (process.env.APP_URL || process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000')
    .trim()
    .replace(/\/$/, '');

  const port = Number(process.env.PORT || 3000);

  return {
    supabaseUrl,
    supabasePublishableKey,
    supabaseSecretKey,
    geminiApiKey,
    supabaseConfigured,
    geminiConfigured,
    siteUrl,
    port,
  };
}
