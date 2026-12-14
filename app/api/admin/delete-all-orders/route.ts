import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getBearerToken, verifyAccessToken } from '@/lib/server-auth';

export async function DELETE(request: Request) {
  // Hanya super_admin yang login yang boleh menghapus semua order
  const auth = await verifyAccessToken(getBearerToken(request), ['super_admin']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { error } = await supabaseAdmin
    .from('orders')
    .delete()
    .not('id', 'is', null);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
