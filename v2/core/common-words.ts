// Words that unrelated payees share, so sharing one says nothing. They decide only whether two
// charges in different currencies ask the Owner: a word wrongly added can count one twice.
const lists = [
  // legal forms and titles
  "pte ltd inc llc corp company limited perum persero tbk sdn bhd gmbh yayasan koperasi",
  "bapak ibu bpk sdr sdri mr mrs dokter",
  // trades
  "toko warung kedai depot grosir agen kios pasar store shop mart market minimarket supermarket",
  "cafe kafe coffee kopi resto restoran restaurant rumah makan bakery roti apotek apotik klinik",
  "salon laundry bengkel hotel travel tour food foods mie ayam nasi bakso sate seafood",
  // payments and banks
  "pay payment payments qris transfer virtual account bank bca bri bni transaksi pembayaran",
  "pembelian tagihan topup online digital merchant admin biaya kartu debit kredit",
  // business-name filler
  "abadi jaya makmur sejahtera sentosa utama maju mandiri berkah barokah bersama mitra karya",
  "indah agung baru prima sukses lestari mulia sinar cahaya putra putri group grup media",
  "indonesia indo nusantara international internasional global asia express official",
  "the and dan com www",
  // geography
  "jakarta bandung surabaya medan semarang makassar palembang tangerang depok bekasi bogor",
  "yogyakarta jogja solo malang denpasar bali batam pekanbaru padang lampung balikpapan",
  "samarinda manado pontianak banjarmasin cirebon serpong bintaro",
  "pusat barat timur selatan utara raya kota kab kec jalan mall plaza square center centre",
  "city cabang kawasan ruko gedung lantai",
  // names that many people carry
  "muhammad mohammad mohamad ahmad achmad abdul sri dewi dwi tri nur siti putu made wayan",
  "agus budi adi eka rizky",
];

export const commonWords: ReadonlySet<string> = new Set(lists.join(" ").split(" "));
