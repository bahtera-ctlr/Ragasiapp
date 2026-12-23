'use client';

import { ReactNode, useState } from 'react';
import { useRouter } from 'next/navigation';

export interface ItemMenu<K extends string> {
  key: K;
  label: string;
  icon: string;
  /** Angka kecil di kanan menu, misalnya jumlah invoice yang menunggu. */
  jumlah?: number;
}

interface Props<K extends string> {
  /** Nama dashboard, tampil kecil di bawah judul. */
  namaDashboard: string;
  menu: ItemMenu<K>[];
  aktif: K;
  onPilih: (key: K) => void;
  onLogout: () => void;
  isSuperAdmin?: boolean;
  children: ReactNode;
}

/**
 * Kerangka halaman dengan menu samping yang bisa disembunyikan / dimunculkan,
 * sama seperti di Marketing dan Super Admin.
 * HP: menu berupa laci yang dibuka lewat tombol ☰.
 * Layar lebar: menu berupa kolom kiri yang bisa disembunyikan lewat tombol ☰.
 */
export default function MenuSamping<K extends string>({
  namaDashboard, menu, aktif, onPilih, onLogout, isSuperAdmin, children,
}: Props<K>) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuDesktop, setMenuDesktop] = useState(true);
  const judul = menu.find((m) => m.key === aktif)?.label ?? namaDashboard;

  return (
    <div className="min-h-screen bg-black text-white">
      <header className="bg-gray-900 border-b border-gray-800 sticky top-0 z-30">
        <div className="px-3 sm:px-6 py-2.5 sm:py-3 flex items-center gap-3">
          <button
            onClick={() => {
              if (window.matchMedia('(min-width: 1024px)').matches) setMenuDesktop((v) => !v);
              else setMenuOpen((v) => !v);
            }}
            aria-label="Buka/tutup menu"
            className="p-2 -ml-1 rounded-lg text-gray-300 hover:bg-gray-800 hover:text-white"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="w-6 h-6">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-base sm:text-xl font-bold leading-tight truncate">{judul}</h1>
            <p className="text-gray-400 text-[11px] sm:text-xs leading-tight">{namaDashboard}</p>
          </div>
          <button
            onClick={onLogout}
            aria-label="Logout"
            title="Logout"
            className="p-2 rounded-lg text-red-400 hover:bg-red-600 hover:text-white"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <path d="M16 17l5-5-5-5" />
              <path d="M21 12H9" />
            </svg>
          </button>
        </div>
      </header>

      {menuOpen && (
        <div className="fixed inset-0 bg-black/60 z-30 lg:hidden" onClick={() => setMenuOpen(false)} />
      )}

      <div className="flex">
        <aside
          className={`fixed lg:sticky top-0 lg:top-16 lg:self-start left-0 z-40 lg:z-10 h-full lg:h-[calc(100vh-4rem)] w-64 shrink-0 bg-gray-900 border-r border-gray-800 overflow-y-auto transition-transform duration-200
            ${menuOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0 ${menuDesktop ? 'lg:block' : 'lg:hidden'}`}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-800 lg:hidden">
            <span className="font-bold">Menu</span>
            <button onClick={() => setMenuOpen(false)} aria-label="Tutup menu" className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-800 hover:text-white text-xl leading-none">✕</button>
          </div>
          <nav className="p-2 space-y-0.5">
            {menu.map(({ key, label, icon, jumlah }) => (
              <button
                key={key}
                onClick={() => { onPilih(key); setMenuOpen(false); }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left transition-colors ${
                  aktif === key ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-800'
                }`}
              >
                <span className="w-5 text-center">{icon}</span>
                <span className="flex-1">{label}</span>
                {jumlah !== undefined && (
                  <span className={`min-w-6 px-1.5 py-0.5 rounded-full text-[11px] font-bold text-center ${
                    aktif === key ? 'bg-white/20 text-white' : 'bg-gray-800 text-gray-300'
                  }`}>{jumlah}</span>
                )}
              </button>
            ))}
            {isSuperAdmin && (
              <>
                <div className="my-2 border-t border-gray-800" />
                <button
                  onClick={() => router.push('/admin-super')}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left text-yellow-300 hover:bg-gray-800"
                >
                  <span className="w-5 text-center">←</span>
                  Super Admin
                </button>
              </>
            )}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
