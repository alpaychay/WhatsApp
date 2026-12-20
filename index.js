const fs = require('fs')
const express = require('express')
const pino = require('pino')
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} = require('@whiskeysockets/baileys')

const PORT = process.env.PORT || 3000
const AUTH_DIR = process.env.AUTH_DIR || './sesi'
const log = pino({ level: 'silent' })

let sock = null
let status = 'terputus' // terputus | menunggu_kode | menghubungkan | terhubung
let nomor = null
let sibuk = false
let terakhirMinta = 0

const tunggu = (ms) => new Promise((r) => setTimeout(r, ms))

async function mulai() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const { version } = await fetchLatestBaileysVersion()

  sock = makeWASocket({
    version,
    auth: state,
    logger: log,
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false
  })
  const ini = sock

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (ini !== sock) return
    if (connection === 'open') {
      status = 'terhubung'
      nomor = (sock.user?.id || '').split(':')[0].split('@')[0] || nomor
      console.log('Terhubung:', nomor)
    }
    if (connection === 'close') {
      const kode = lastDisconnect?.error?.output?.statusCode
      if (kode === DisconnectReason.loggedOut) {
        console.log('Logout dari WhatsApp, sesi dihapus')
        fs.rmSync(AUTH_DIR, { recursive: true, force: true })
        status = 'terputus'
        nomor = null
        sock = null
        return
      }
      // Setelah memasukkan kode pairing, WhatsApp memang memutus sekali
      // dan koneksi harus dibuka ulang. Ini normal.
      status = state.creds.registered ? 'menghubungkan' : status
      console.log('Koneksi tertutup (' + kode + '), mencoba lagi')
      await tunggu(2000)
      mulai().catch((e) => console.error('Gagal menyambung ulang:', e.message))
    }
  })
}

const app = express()
app.use(express.json())

app.get('/', (req, res) => res.json({ ok: true }))

app.get('/status', (req, res) => {
  res.json({ ok: true, status, nomor })
})

app.post('/pair', async (req, res) => {
  const n = String(req.body?.nomor || '').replace(/\D/g, '')
  if (n.length < 8 || n.length > 15 || n.startsWith('0')) {
    return res.status(400).json({
      ok: false,
      pesan: 'Nomor harus pakai kode negara tanpa 0 atau +, contoh 628123456789'
    })
  }
  if (status === 'terhubung') {
    return res.status(409).json({ ok: false, pesan: 'Sudah terhubung ke ' + nomor })
  }
  if (sibuk) {
    return res.status(429).json({ ok: false, pesan: 'Sedang memproses, coba lagi sebentar' })
  }
  if (Date.now() - terakhirMinta < 20000) {
    return res.status(429).json({ ok: false, pesan: 'Tunggu 20 detik sebelum minta kode lagi' })
  }

  sibuk = true
  terakhirMinta = Date.now()
  try {
    // mulai dari sesi bersih supaya kode selalu baru
    try { sock?.end(undefined) } catch (e) {}
    sock = null
    fs.rmSync(AUTH_DIR, { recursive: true, force: true })
    await mulai()
    await tunggu(3000)

    const kode = await sock.requestPairingCode(n)
    nomor = n
    status = 'menunggu_kode'
    const rapi = kode.match(/.{1,4}/g).join('-')
    res.json({ ok: true, nomor: n, kode: rapi })
  } catch (e) {
    console.error('Gagal minta kode:', e.message)
    res.status(500).json({ ok: false, pesan: 'Gagal meminta kode pairing: ' + e.message })
  } finally {
    sibuk = false
  }
})

app.listen(PORT, '0.0.0.0', () => {
  console.log('API jalan di port ' + PORT)
  // jika sesi lama masih ada, sambung otomatis
  if (fs.existsSync(AUTH_DIR + '/creds.json')) {
    status = 'menghubungkan'
    mulai().catch((e) => console.error('Gagal start:', e.message))
  }
})
