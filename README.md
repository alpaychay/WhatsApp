# WhatsApp REST API (Baileys)

API_KEY=rahasiamu npm start

## Alur
1. POST /sessions/main/connect   body {"phone":"6281234567890"}  (pairing code) atau {} (QR)
2. GET  /sessions/main           -> ambil "pairingCode" atau "qr"
   (atau GET /sessions/main/qr.png)
3. WhatsApp > Perangkat tertaut > Tautkan perangkat
   - pairing: "Tautkan dengan nomor telepon" lalu masukkan kode
   - QR: scan
4. Status jadi "connected"
5. POST /sessions/main/send      body {"to":"6281...","text":"Halo"}

Semua request wajib header: x-api-key: <API_KEY>
Pasang persistent volume di folder ./sessions (atau set SESSIONS_DIR).
