import { redirect } from 'next/navigation';

// Role Admin Ekspedisi & Petugas Ekspedisi sudah disatukan menjadi satu role
// "Petugas Ekspedisi" dengan halaman /admin-logistik-out (rencana kirim,
// update status, foto bukti & riwayat). Link lama diarahkan ke sana.
export default function PetugasEkspedisiRedirect() {
  redirect('/admin-logistik-out');
}
