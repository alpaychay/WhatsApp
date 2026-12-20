const express = require("express");
const path = require("path");
const fs = require("fs");
const pino = require("pino");
const QRCode = require("qrcode");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} = require("@whiskeysockets/baileys");

const API_KEY = process.env.API_KEY;
if (!API_KEY) {
  console.error("Set environment variable API_KEY dulu (kunci rahasia untuk mengakses API ini).");
  process.exit(1);
}
// Pasang volume/disk persisten di folder ini supaya sesi tidak hilang saat restart.
const SESSIONS_DIR = process.env.SESSIONS_DIR || path.join(__dirname, "sessions");
fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const logger = pino({ level: "silent" });
const sessions = new Map(); // id -> { sock, status, qr, pairingCode, error }

const validId = (id) => /^[A-Za-z0-9_-]{1,40}$/.test(id);
const digits = (s) => String(s || "").replace(/\D/g, "");

async function startSession(id, phone) {
  const existing = sessions.get(id);
  if (existing) return existing;

  const dir = path.join(SESSIONS_DIR, id);
  const { state, saveCreds } = await useMultiFileAuthState(dir);
  const { version } = await fetchLatestBaileysVersion();

  const s = { sock: null, status: "connecting", qr: null, pairingCode: null, error: null };
  sessions.set(id, s);

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers.macOS("Chrome"),
    printQRInTerminal: false,
  });
  s.sock = sock;

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (u) => {
    const { connection, lastDisconnect, qr } = u;

    if (qr) {
      s.status = "waiting_scan";
      s.qr = await QRCode.toDataURL(qr);
      // Pairing code diminta saat QR pertama muncul (sesi belum terdaftar)
      if (phone && !s.pairingCode && !state.creds.registered) {
        try {
          s.pairingCode = await sock.requestPairingCode(digits(phone));
        } catch (e) {
          s.error = e.message;
        }
      }
    }

    if (connection === "open") {
      s.status = "connected";
      s.qr = null;
      s.pairingCode = null;
      s.error = null;
    }

    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      sessions.delete(id);
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(dir, { recursive: true, force: true });
      } else {
        // Reconnect otomatis (termasuk restart wajib setelah pairing berhasil)
        setTimeout(() => startSession(id, phone).catch(console.error), 2000);
      }
    }
  });

  return s;
}

const view = (id, s) => ({
  id,
  status: s ? s.status : "not_started",
  pairingCode: s?.pairingCode || null,
  qr: s?.qr || null, // data URL PNG
  error: s?.error || null,
});

const app = express();
app.use(express.json());

app.use((req, res, next) => {
  if (req.headers["x-api-key"] !== API_KEY) return res.status(401).json({ error: "API key salah/tidak ada" });
  next();
});

app.param("id", (req, res, next, id) => {
  if (!validId(id)) return res.status(400).json({ error: "id sesi tidak valid (huruf/angka/_/-, maks 40)" });
  next();
});

// Mulai sesi. Body: { "phone": "6281234567890" } -> pakai pairing code; tanpa phone -> QR saja.
app.post("/sessions/:id/connect", async (req, res) => {
  try {
    const s = await startSession(req.params.id, req.body?.phone);
    res.json(view(req.params.id, s));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Status + QR (data URL) + pairing code. Poll endpoint ini sampai muncul.
app.get("/sessions/:id", (req, res) => {
  res.json(view(req.params.id, sessions.get(req.params.id)));
});

// QR sebagai gambar PNG (bisa langsung dibuka di browser dengan header API key / dipakai <img>)
app.get("/sessions/:id/qr.png", (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s?.qr) return res.status(404).json({ error: "QR belum tersedia atau sudah terhubung" });
  res.type("png").send(Buffer.from(s.qr.split(",")[1], "base64"));
});

// Kirim pesan teks. Body: { "to": "6281234567890", "text": "Halo" }
app.post("/sessions/:id/send", async (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s || s.status !== "connected") return res.status(409).json({ error: "Sesi belum terhubung" });
  const to = digits(req.body?.to);
  const text = req.body?.text;
  if (!to || !text) return res.status(400).json({ error: "'to' dan 'text' wajib diisi" });
  try {
    const r = await s.sock.sendMessage(`${to}@s.whatsapp.net`, { text });
    res.json({ success: true, messageId: r?.key?.id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Logout & hapus sesi
app.delete("/sessions/:id", async (req, res) => {
  const id = req.params.id;
  const s = sessions.get(id);
  try {
    if (s?.sock) await s.sock.logout();
  } catch {}
  sessions.delete(id);
  fs.rmSync(path.join(SESSIONS_DIR, id), { recursive: true, force: true });
  res.json({ success: true });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`WhatsApp API di port ${port}`);
  // Sambungkan ulang semua sesi yang tersimpan
  for (const id of fs.readdirSync(SESSIONS_DIR)) {
    if (validId(id)) startSession(id).catch(console.error);
  }
});
