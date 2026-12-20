<script lang="ts">
  import { resolve } from "$app/paths";
  import LegalPage from "$lib/legal/LegalPage.svelte";

  const contact = "michael@monosodiums.com";
  const policy = "https://developers.google.com/terms/api-services-user-data-policy";
  const permissions = "https://myaccount.google.com/connections";
</script>

<LegalPage title="Kebijakan Privasi · Privacy Policy · Fud">
  {#snippet id()}
    <h1>Kebijakan Privasi</h1>
    <p>Berlaku sejak 19 Desember 2026</p>

    <h2>Siapa kami</h2>
    <p>
      monosodiums mengelola Fud, pencatat pengeluaran pribadi untuk bank dan dompet digital di
      Indonesia. Hubungi kami di <a href="mailto:{contact}">{contact}</a>.
    </p>

    <h2>Masuk</h2>
    <p>
      WorkOS AuthKit menangani proses masuk dan menyimpan alamat email akunmu. Fud menyimpan ID
      pengguna WorkOS dan memakainya untuk membatasi setiap catatan hanya untukmu. Browser menyimpan
      cookie sesi terenkripsi sampai kamu keluar, paling lama 400 hari.
    </p>

    <h2>Gmail</h2>
    <p>
      Menyambungkan Gmail bersifat opsional. Fud meminta izin Google
      <code>https://www.googleapis.com/auth/gmail.readonly</code>. Izin ini membolehkan Fud membaca
      email dan pengaturan Gmail. Izin ini tidak membolehkan Fud mengirim, mengubah, atau menghapus
      email.
    </p>
    <ul>
      <li>
        Google memberi izin baca untuk seluruh kotak surat. Fud hanya mencari sumber yang kamu
        pilih: email BCA, kartu debit KlikBCA, struk Grab, struk Apple yang kamu teruskan dari Gmail
        itu, dan, jika kamu memilihnya, email dari pengirim lain dengan subjek transaksi, seperti
        “Pembayaran berhasil” atau “Your receipt”. Pencarian melewati spam, sampah, draf, dan email
        di atas 256 KB. Riwayat awal mencakup 30, 90, atau 365 hari, sesuai pilihanmu.
      </li>
      <li>
        Sebelum mengambil isi email, Fud memeriksa pengirim, subjek, tanggal, dan ukuran. Email dari
        pengirim lain juga harus lolos pemeriksaan DMARC atau DKIM Gmail untuk domain pengirimnya.
        Fud tidak mengambil isi email yang gagal pemeriksaan ini.
      </li>
      <li>
        Fud membaca isi email di memori, mengambil data transaksinya, lalu membuang isinya. Fud
        tidak menyimpan isi email dan tidak mengunduh lampiran.
      </li>
      <li>
        Untuk setiap email yang dipilih, Fud menyimpan ID pesan Gmail untuk mencegah catatan ganda,
        alamat Gmail yang tersambung, alamat pengirim, subjek, waktu diterima, dan status
        pemrosesan. Subjek email dari pengirim lain diganti label tetap. Email dari pengirim lain
        yang tidak menghasilkan transaksi tidak meninggalkan catatan.
      </li>
      <li>
        Dari setiap transaksi, Fud menyimpan jumlah, mata uang, debit atau kredit, nama penerima
        (Payee), waktu transaksi, nomor referensi jika ada, dan penanda transfer atau uang masuk.
        Dari struk Grab, Fud menyimpan kode pemesanan, jenis (perjalanan atau tip), jumlah, serta
        lokasi jemput dan tujuan.
      </li>
      <li>
        Fud mengenkripsi token OAuth Google di server dengan AES-GCM. Token tidak pernah dikirim ke
        browser.
      </li>
      <li>
        <strong>Putuskan Gmail</strong> di Pengaturan menghapus token dan koneksi Gmail, lalu
        meminta Google mencabut akses Fud. Jika Google tidak mengonfirmasi, Fud memintamu mencabut
        akses di
        <a href={permissions}>pengaturan Akun Google</a>. Transaksi yang sudah tercatat tetap
        tersimpan sampai kamu meminta penghapusan.
      </li>
    </ul>

    <h2>Kebijakan Data Pengguna Layanan API Google</h2>
    <blockquote>
      Penggunaan dan pengalihan informasi yang diterima Fud dari Google API ke aplikasi lain akan
      mematuhi <a href={policy}>Kebijakan Data Pengguna Layanan API Google</a>, termasuk persyaratan
      Penggunaan Terbatas (Limited Use).
    </blockquote>
    <ul>
      <li>Fud memakai data Gmail hanya untuk membuat dan menampilkan catatan pengeluaranmu.</li>
      <li>Fud tidak memakai data Gmail untuk iklan dan tidak menjualnya.</li>
      <li>
        Fud hanya mengalihkan data Gmail untuk menjalankan fitur yang kamu pakai, seperti yang
        dijelaskan di bagian AI dan asisten, untuk keamanan, atau jika diwajibkan hukum.
      </li>
      <li>
        Tidak ada orang yang membaca data Gmail-mu, kecuali dengan izinmu untuk pesan tertentu,
        untuk keamanan seperti menyelidiki penyalahgunaan, atau jika diwajibkan hukum.
      </li>
      <li>
        Fud tidak memakai data Gmail untuk mengembangkan, memperbaiki, atau melatih model AI atau
        machine learning umum.
      </li>
    </ul>

    <h2>Pemrosesan AI</h2>
    <p>Fud memakai Google Gemini API untuk dua fitur.</p>
    <ul>
      <li>
        <strong>Saran Grup.</strong> Untuk Payee tanpa Grup, termasuk Payee dari transaksi Gmail, Fud
        mengirim nama Payee, satu jumlah dan mata uangnya, serta beberapa Payee yang sudah kamu kelompokkan
        beserta Grupnya. Gemini menyarankan Grup. Fud menyimpan sarannya. Isi email tidak dikirim.
      </li>
      <li>
        <strong>Struk, pesan suara, dan PDF.</strong> File yang kamu kirim melalui asisten yang tersambung
        dikirim ke Gemini untuk membaca transaksinya. Fud menyimpan hasilnya sebagai draf, bukan filenya.
        Draf yang tidak kamu simpan terhapus setelah 24 jam.
      </li>
    </ul>
    <p>Pengalihan ini hanya terjadi untuk menjalankan fitur yang kamu lihat dan pakai di Fud.</p>

    <h2>Asisten yang tersambung</h2>
    <p>
      Kamu bisa menyambungkan klien AI, misalnya asisten WhatsApp, melalui OAuth WorkOS. Dengan
      akses baca, asisten bisa membaca transaksi, Payee, Grup, ringkasan, dan aturan pengeluaran,
      termasuk transaksi dari Gmail. Asisten tidak menerima email, subjek, atau nomor referensi.
      Dengan akses tulis, asisten bisa menambah dan menghapus transaksi serta mengubah Grup.
      Mengubah aturan pengeluaran perlu izin terpisah. Ubah atau cabut akses kapan saja di
      Pengaturan, bagian Akses AI. Data yang diterima asisten tunduk pada kebijakan penyedia asisten
      itu.
    </p>

    <h2>Laporan</h2>
    <p>
      Asisten bisa membuat laporan PDF, Excel, atau CSV. Fud menyimpan file di Cloudflare R2 dan
      berhenti menyajikannya setelah 90 hari. Tautan unduhan berakhir setelah 7 hari, atau lebih
      cepat jika akses asisten itu berubah atau dicabut.
    </p>

    <h2>Notifikasi</h2>
    <p>
      Jika kamu menyalakan notifikasi, Fud menyimpan alamat langganan push browsermu. Peringatan
      dikirim terenkripsi melalui layanan push milik pembuat browser.
    </p>

    <h2>Di perangkatmu</h2>
    <p>
      Browser menyimpan salinan catatanmu agar Fud cepat terbuka, serta pilihan tema. Keluar
      menghapus salinan catatan itu.
    </p>

    <h2>Pemroses data</h2>
    <ul>
      <li>Cloudflare: hosting, database D1, penyimpanan R2, dan antrean kerja.</li>
      <li>WorkOS: proses masuk dan otorisasi asisten.</li>
      <li>Google: Gmail API dan Gemini API.</li>
      <li>Sentry: laporan kesalahan, disimpan di Amerika Serikat.</li>
      <li>PostHog: catatan pemakaian, disimpan di Uni Eropa.</li>
    </ul>
    <p>
      Fud mencatat pemakaian dengan ID acak, bukan nama atau emailmu. Catatan itu memuat layar yang
      kamu buka, cara kamu menambah pembayaran, serta saat kamu menyambungkan Gmail atau asisten,
      mengelompokkan Payee, mengekspor laporan, menghapus pembayaran, atau menyalakan dan mematikan
      notifikasi. Catatan itu tidak memuat nominal, nama Payee, isi email, atau data apa pun dari
      Gmail. Kamu bisa mematikannya di Pengaturan.
    </p>
    <p>
      Laporan kesalahan memuat jenis kesalahan, letaknya di kode, dan ID acak yang sama. Fud
      membuang token, parameter URL, nominal, alamat email, dan isi email sebelum laporan dikirim.
      Fud tidak memasang iklan. Pemroses ini dapat memproses data di luar Indonesia.
    </p>

    <h2>Penyimpanan dan penghapusan</h2>
    <p>
      Fud menyimpan catatanmu selama akunmu ada. Kamu bisa memutus Gmail kapan saja di Pengaturan.
      Fud belum punya tombol hapus akun. Kirim email ke <a href="mailto:{contact}">{contact}</a>
      dari alamat akunmu untuk meminta salinan, koreksi, atau penghapusan semua datamu. Kami menghapusnya
      dalam 30 hari.
    </p>

    <h2>Anak</h2>
    <p>Fud bukan untuk orang di bawah 13 tahun.</p>

    <h2>Perubahan</h2>
    <p>
      Kami memperbarui halaman ini dan tanggal berlakunya. Jika perubahan memperluas cara Fud
      memakai data Google, kami meminta persetujuanmu lebih dulu. Baca juga
      <a href={resolve("/terms")}>Ketentuan Layanan</a>.
    </p>
  {/snippet}

  {#snippet en()}
    <h1>Privacy Policy</h1>
    <p>Effective 19 December 2026</p>

    <h2>Who we are</h2>
    <p>
      monosodiums operates Fud, a personal spending tracker for Indonesian banks and e-wallets.
      Contact us at <a href="mailto:{contact}">{contact}</a>.
    </p>

    <h2>Sign-in</h2>
    <p>
      WorkOS AuthKit runs sign-in and stores your account email address. Fud stores your WorkOS user
      ID and uses it to scope every record to you. Your browser keeps an encrypted session cookie
      until you sign out, for up to 400 days.
    </p>

    <h2>Gmail</h2>
    <p>
      Connecting Gmail is optional. Fud requests the Google scope
      <code>https://www.googleapis.com/auth/gmail.readonly</code>. It lets Fud read Gmail messages
      and settings. It does not let Fud send, change, or delete email.
    </p>
    <ul>
      <li>
        Google grants read access to the whole mailbox. Fud searches only the sources you choose:
        BCA email, KlikBCA debit card email, Grab receipts, Apple receipts you forward from that
        Gmail address, and, if you choose it, email from other senders with a transaction subject,
        such as “Pembayaran berhasil” or “Your receipt”. The search skips spam, trash, drafts, and
        messages over 256 KB. The first import covers 30, 90, or 365 days, as you choose.
      </li>
      <li>
        Before Fud fetches a message body, it checks sender, subject, date, and size. Email from
        other senders must also pass Gmail’s DMARC or DKIM check for the sender’s domain. Fud does
        not fetch the body of a message that fails these checks.
      </li>
      <li>
        Fud reads the body in memory, extracts the transaction, and discards the body. Fud does not
        store message bodies and does not download attachments.
      </li>
      <li>
        For each selected message, Fud stores the Gmail message ID to prevent duplicates, the
        connected Gmail address, the sender address, the subject, the received time, and the parse
        status. A fixed label replaces the subject of email from other senders. Email from other
        senders that yields no transaction leaves no record.
      </li>
      <li>
        For each transaction, Fud stores the amount, currency, debit or credit, payee name, time,
        reference number if any, and a transfer or incoming-money flag. For Grab receipts, Fud
        stores the booking code, kind (ride or tip), amount, and pickup and drop-off places.
      </li>
      <li>
        Fud encrypts Google OAuth tokens on the server with AES-GCM. Tokens never reach the browser.
      </li>
      <li>
        <strong>Putuskan Gmail</strong> (Disconnect Gmail) in Settings deletes the tokens and the
        Gmail connection, then asks Google to revoke Fud’s access. If Google does not confirm, Fud
        asks you to remove access in your <a href={permissions}>Google Account settings</a>.
        Transactions already recorded stay until you ask for deletion.
      </li>
    </ul>

    <h2>Google API Services User Data Policy</h2>
    <blockquote>
      Fud’s use and transfer to any other app of information received from Google APIs will adhere
      to <a href={policy}>Google API Services User Data Policy</a>, including the Limited Use
      requirements.
    </blockquote>
    <ul>
      <li>Fud uses Gmail data only to build and show your spending record.</li>
      <li>Fud does not use Gmail data for advertising and does not sell it.</li>
      <li>
        Fud transfers Gmail data only to provide features you use, as the AI and assistant sections
        describe, for security, or when the law requires it.
      </li>
      <li>
        No person reads your Gmail data, except with your consent for specific messages, for
        security purposes such as investigating abuse, or when the law requires it.
      </li>
      <li>
        Fud does not use Gmail data to develop, improve, or train generalized AI or machine learning
        models.
      </li>
    </ul>

    <h2>AI processing</h2>
    <p>Fud uses the Google Gemini API for two features.</p>
    <ul>
      <li>
        <strong>Group suggestions.</strong> For a payee without a Group, including payees from Gmail transactions,
        Fud sends the payee name, one amount and its currency, and some payees you already grouped with
        their Groups. Gemini suggests a Group. Fud stores the suggestion. No email body is sent.
      </li>
      <li>
        <strong>Receipts, voice notes, and PDFs.</strong> Files you send through a connected assistant
        go to Gemini to read the transaction. Fud stores the result as a draft, not the file. Drafts you
        do not save are deleted after 24 hours.
      </li>
    </ul>
    <p>These transfers happen only to provide features you see and use in Fud.</p>

    <h2>Connected assistants</h2>
    <p>
      You can connect an AI client, such as a WhatsApp assistant, through WorkOS OAuth. With read
      access, the assistant can read transactions, payees, Groups, summaries, and spending rules,
      including transactions from Gmail. It does not receive email messages, subjects, or reference
      numbers. With write access, it can add and delete transactions and change Groups. Changing
      spending rules needs a separate permission. Change or revoke access at any time in Settings,
      under Akses AI (AI access). Data the assistant receives falls under that assistant provider’s
      policy.
    </p>

    <h2>Reports</h2>
    <p>
      An assistant can create PDF, Excel, or CSV reports. Fud stores the files in Cloudflare R2 and
      stops serving them after 90 days. Download links expire after 7 days, or sooner if that
      assistant’s access changes or is revoked.
    </p>

    <h2>Notifications</h2>
    <p>
      If you turn on notifications, Fud stores your browser’s push subscription. Alerts travel
      encrypted through the browser maker’s push service.
    </p>

    <h2>On your device</h2>
    <p>
      Your browser keeps a copy of your record so Fud opens fast, and your theme choice. Signing out
      clears that copy of your record.
    </p>

    <h2>Processors</h2>
    <ul>
      <li>Cloudflare: hosting, D1 database, R2 storage, and job queues.</li>
      <li>WorkOS: sign-in and assistant authorization.</li>
      <li>Google: Gmail API and Gemini API.</li>
      <li>Sentry: error reports, stored in the United States.</li>
      <li>PostHog: usage records, stored in the European Union.</li>
    </ul>
    <p>
      Fud records usage under a random ID, not your name or email. It records the screens you open,
      how you add payments, and when you connect Gmail or an assistant, group a Payee, export a
      report, delete a payment, or turn notifications on or off. It records no amounts, Payee names,
      email content, or any data from Gmail. You can turn this off in Settings.
    </p>
    <p>
      Error reports carry the error type, where it happened in the code, and the same random ID. Fud
      strips tokens, URL parameters, amounts, email addresses, and email content before it sends a
      report. Fud shows no ads. These processors may process data outside Indonesia.
    </p>

    <h2>Retention and deletion</h2>
    <p>
      Fud keeps your record while your account exists. You can disconnect Gmail at any time in
      Settings. Fud has no self-serve account deletion yet. Email
      <a href="mailto:{contact}">{contact}</a> from your account address to request a copy, a correction,
      or deletion of all your data. We delete it within 30 days.
    </p>

    <h2>Children</h2>
    <p>Fud is not for people under 13.</p>

    <h2>Changes</h2>
    <p>
      We update this page and its effective date. If a change widens how Fud uses Google data, we
      ask for your consent first. See also the <a href={resolve("/terms")}>Terms of Service</a>.
    </p>
  {/snippet}
</LegalPage>
