import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getServerConfig } from './env.ts';

let adminClient: SupabaseClient | null = null;
let cachedAdminKey = '';

export function getSupabaseAdmin(): SupabaseClient | null {
  const cfg = getServerConfig();
  if (!cfg.supabaseConfigured) return null;
  if (!adminClient || cachedAdminKey !== cfg.supabaseSecretKey) {
    adminClient = createClient(cfg.supabaseUrl, cfg.supabaseSecretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    cachedAdminKey = cfg.supabaseSecretKey;
  }
  return adminClient;
}

export function createSupabaseUserClient(accessToken: string): SupabaseClient | null {
  const cfg = getServerConfig();
  if (!cfg.supabaseConfigured) return null;
  return createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    },
  });
}

export async function createPrivateSignedDownloadUrl(
  bucket: 'case-documents' | 'web-snapshots' | 'exports',
  storagePath: string,
  expiresInSec = 300,
): Promise<string | null> {
  const admin = getSupabaseAdmin();
  if (!admin || !storagePath) return null;
  const { data, error } = await admin.storage
    .from(bucket)
    .createSignedUrl(storagePath, expiresInSec);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}
