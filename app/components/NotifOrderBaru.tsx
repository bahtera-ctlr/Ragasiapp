'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';

/**
 * Notifikasi order baru untuk Keuangan: bunyi "ding-dong" + pop-up kanan atas
 * setiap ada invoice Pending (draft/posted) baru dari Marketing.
 * Cek tiap 15 detik; invoice yang sudah ada saat halaman dibuka tidak dibunyikan.
 */

type Notif = { id: string; outlet: string; me: string; amount: number };

const INTERVAL_MS = 15000;
const TAMPIL_MS = 15000;

function bunyiDingDong(ctx: AudioContext) {
  const nada = (freq: number, mulai: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t = ctx.currentTime + mulai;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.65);
  };
  nada(880, 0);    // ding
  nada(660, 0.3);  // dong
}

export default function NotifOrderBaru({ onBuka }: { onBuka: () => void }) {
  const [notifs, setNotifs] = useState<Notif[]>([]);
  const [suaraAktif, setSuaraAktif] = useState(false);
  const sudahDilihat = useRef<Set<string> | null>(null);
  const audioCtx = useRef<AudioContext | null>(null);

  // Browser hanya mengizinkan suara setelah pengguna klik halaman sekali
  useEffect(() => {
    const aktifkan = () => {
      if (!audioCtx.current) {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        audioCtx.current = new AC();
      }
      audioCtx.current.resume().then(() => setSuaraAktif(audioCtx.current?.state === 'running'));
    };
    window.addEventListener('pointerdown', aktifkan);
    window.addEventListener('keydown', aktifkan);
    return () => {
      window.removeEventListener('pointerdown', aktifkan);
      window.removeEventListener('keydown', aktifkan);
    };
  }, []);

  const tutup = useCallback((id: string) => {
    setNotifs((n) => n.filter((x) => x.id !== id));
  }, []);

  const cek = useCallback(async () => {
    const { data, error } = await supabase
      .from('invoices')
      .select('id, amount, outlet_id')
      .in('status', ['draft', 'posted'])
      .order('created_at', { ascending: false })
      .limit(200);
    if (error || !data) return;

    // Pemuatan pertama: catat yang sudah ada, tanpa bunyi
    if (!sudahDilihat.current) {
      sudahDilihat.current = new Set(data.map((d) => d.id));
      return;
    }
    const baru = data.filter((d) => !sudahDilihat.current!.has(d.id));
    if (baru.length === 0) return;
    baru.forEach((d) => sudahDilihat.current!.add(d.id));

    const outletIds = [...new Set(baru.map((d) => d.outlet_id).filter(Boolean))];
    const { data: outlets } = await supabase.from('outlets').select('id, name, me').in('id', outletIds);
    const peta = new Map((outlets || []).map((o) => [o.id, o]));

    const item: Notif[] = baru.map((d) => ({
      id: d.id,
      outlet: String(peta.get(d.outlet_id)?.name || 'Outlet'),
      me: String(peta.get(d.outlet_id)?.me || '-'),
      amount: Number(d.amount || 0),
    }));
    setNotifs((n) => [...item, ...n].slice(0, 5));
    item.forEach((x) => setTimeout(() => tutup(x.id), TAMPIL_MS));

    if (audioCtx.current?.state === 'running') bunyiDingDong(audioCtx.current);
  }, [tutup]);

  useEffect(() => {
    cek();
    const t = setInterval(cek, INTERVAL_MS);
    const onVisible = () => { if (!document.hidden) cek(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [cek]);

  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col items-end gap-2 w-80 max-w-[calc(100vw-2rem)]">
      {!suaraAktif && (
        <div className="text-xs bg-gray-800/90 border border-gray-600 text-gray-300 rounded-full px-3 py-1 shadow">
          🔇 Klik di mana saja untuk aktifkan suara notifikasi
        </div>
      )}
      {notifs.map((n) => (
        <div
          key={n.id}
          role="alert"
          onClick={() => { onBuka(); tutup(n.id); }}
          className="w-full cursor-pointer bg-blue-600 hover:bg-blue-500 text-white rounded-lg shadow-2xl border border-blue-300 p-3 animate-[pulse_1s_ease-in-out_2]"
        >
          <div className="flex items-start gap-2">
            <span className="text-xl leading-none">🔔</span>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-sm">Order baru masuk</p>
              <p className="text-sm truncate">{n.outlet}</p>
              <p className="text-xs text-blue-100">
                {n.me} · Rp {n.amount.toLocaleString('id-ID')}
              </p>
            </div>
            <button
              aria-label="Tutup"
              onClick={(e) => { e.stopPropagation(); tutup(n.id); }}
              className="text-blue-100 hover:text-white text-lg leading-none"
            >
              ✕
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
