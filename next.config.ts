import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Hanya untuk server lokal (npm run dev): izinkan dibuka lewat 127.0.0.1.
  // Tanpa ini Next.js memblokir JavaScript dev sehingga halaman tidak bisa diklik.
  allowedDevOrigins: ['127.0.0.1'],
  /* Optimasi performance */
  images: {
    formats: ['image/avif', 'image/webp'],
  },
  // Compress files
  compress: true,
  // Streaming untuk faster loading
  experimental: {
    optimizePackageImports: ["@supabase/supabase-js"],
  },
};

export default nextConfig;
