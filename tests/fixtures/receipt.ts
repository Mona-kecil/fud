import type { EmailPayload } from "../../domain/emailPayload";

// Fictional messages exercise table cells, paragraphs and plain-text notifications.
export const walletReceipt = {
  gmailMessageId: "sample-wallet",
  from: "receipts@dompet.example",
  subject: "Pembayaran QRIS berhasil #FIKTIF-0123",
  receivedAt: Date.parse("2026-10-18T12:07:30+07:00"),
  html: `<html><head><style>.small{font-size:12px}</style></head><body>
  <h1>Pembayaran berhasil</h1><table>
  <tr><td>Nama Merchant</td><td>Toko Awan &amp; Bulan</td></tr>
  <tr><td>Nominal</td><td>Rp48.500</td></tr>
  <tr><td>Biaya admin</td><td>Rp1.000</td></tr>
  <tr><td>Total Pembayaran</td><td><strong>Rp&nbsp;49.500,00</strong></td></tr>
  <tr><td>Waktu Transaksi</td><td>18 Oktober 2026, 12:06:55 WIB</td></tr>
  <tr><td>ID Transaksi</td><td>FIKTIF-0123</td></tr>
  <tr><td>Sisa saldo</td><td>Rp9.999.999</td></tr></table>
  <p>PRIVATE FOOTER</p></body></html>`,
} satisfies EmailPayload;

export const onlineReceipt = {
  gmailMessageId: "sample-web",
  from: "billing@studio.example",
  subject: "Your receipt from Lantern Studio",
  receivedAt: walletReceipt.receivedAt,
  text: "Subtotal: USD 12.00\nTax: USD 1.25\nAmount paid: USD 13.25\nDate paid: 2026-10-18T05:01:00Z\nPayment ID: IN-34567",
} satisfies EmailPayload;

export const incomingReceipt = {
  gmailMessageId: "sample-incoming",
  from: "notify@bank.example",
  subject: "Transfer masuk",
  receivedAt: walletReceipt.receivedAt,
  html: "<div>Transfer masuk</div><p>Nama Pengirim: Jamie Sample</p><p>Jumlah transfer: IDR 1,250,000.00</p>",
} satisfies EmailPayload;
