# Nusa Chat

Aplikasi obrolan real-time berbasis React dan Node.js.

## Fitur
- Login dengan nama pengguna
- Beberapa ruang obrolan
- Pesan real-time menggunakan Socket.IO
- Daftar anggota online
- Indikator sedang mengetik
- Unggah gambar dan file hingga 10 MB
- Panggilan video WebRTC antar pengguna
- Tampilan responsif untuk desktop dan mobile

## Persyaratan
- Node.js 22 atau lebih baru
- Browser modern

## Menjalankan
```sh
npm install
npm install --prefix server
npm install --prefix client
npm run dev
```

Buka `http://localhost:5173` pada dua jendela browser untuk mencoba obrolan.

## Catatan
Panggilan WebRTC memerlukan kamera dan mikrofon. Untuk browser berbeda atau perangkat lain dalam jaringan, gunakan HTTPS atau STUN/TURN produksi.
