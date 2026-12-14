/**
 * Pemeriksaan login & role di SISI SERVER.
 *
 * Dipakai oleh API route dan server action yang memakai service role key,
 * supaya hanya pengguna yang benar-benar login (dan punya role yang tepat)
 * yang bisa menjalankannya. Jangan di-import dari komponen 'use client'.
 */
import { supabaseAdmin } from './supabase-admin';
import type { UserRole } from './auth';

export type AuthedUser = {
  id: string;
  email: string | null;
  name: string | null;
  role: UserRole;
};

export type AuthResult =
  | { ok: true; user: AuthedUser }
  | { ok: false; error: string; status: 401 | 403 | 500 };

/** Ambil token dari header "Authorization: Bearer <token>". */
export function getBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Verifikasi token login Supabase lalu cek role di tabel `users`.
 * Role diambil dari database (bukan dari browser), jadi tidak bisa dipalsukan.
 */
export async function verifyAccessToken(
  token: string | null | undefined,
  allowedRoles: UserRole[]
): Promise<AuthResult> {
  if (!token) {
    return { ok: false, error: 'Sesi login tidak ditemukan. Silakan login ulang.', status: 401 };
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, error: 'Server belum dikonfigurasi (service role key kosong).', status: 500 };
  }

  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !authData?.user) {
    return { ok: false, error: 'Sesi login tidak valid atau sudah kedaluwarsa. Silakan login ulang.', status: 401 };
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('users')
    .select('*')
    .eq('id', authData.user.id)
    .maybeSingle();

  if (profileError || !profile) {
    return { ok: false, error: 'Profil pengguna tidak ditemukan.', status: 403 };
  }

  if (profile.is_active === false) {
    return { ok: false, error: 'Akun Anda sedang dinonaktifkan.', status: 403 };
  }

  if (!allowedRoles.includes(profile.role as UserRole)) {
    return { ok: false, error: 'Anda tidak memiliki akses untuk aksi ini.', status: 403 };
  }

  return {
    ok: true,
    user: {
      id: profile.id,
      email: profile.email ?? null,
      name: profile.name ?? null,
      role: profile.role as UserRole,
    },
  };
}
