<script lang="ts">
  import { resolve } from "$app/paths";
  import LegalPage from "$lib/legal/LegalPage.svelte";

  const contact = "michael@monosodiums.com";
</script>

<LegalPage title="Ketentuan Layanan · Terms of Service · Fud">
  {#snippet id()}
    <h1>Ketentuan Layanan</h1>
    <p>Berlaku sejak 16 Desember 2026</p>

    <h2>Layanan</h2>
    <p>
      monosodiums mengelola Fud, pencatat pengeluaran pribadi. Dengan memakai Fud, kamu menyetujui
      ketentuan ini dan <a href={resolve("/privacy")}>Kebijakan Privasi</a>.
    </p>

    <h2>Akunmu</h2>
    <p>
      Kamu bertanggung jawab atas akunmu, akses Gmail yang kamu berikan, dan asisten AI yang kamu
      sambungkan, termasuk tindakan asisten itu di catatanmu. Jaga akses ke email akunmu.
    </p>

    <h2>Bukan nasihat keuangan</h2>
    <p>
      Fud hanya mencatat. Fud tidak memberi nasihat keuangan, pajak, atau investasi. Catatan bisa
      salah, kurang, atau terlambat. Cocokkan dengan bankmu sebelum mengambil keputusan.
    </p>

    <h2>Penggunaan yang dilarang</h2>
    <ul>
      <li>Menyambungkan Gmail atau akun milik orang lain tanpa izinnya.</li>
      <li>Mengganggu, membebani, atau menembus keamanan Fud.</li>
      <li>Mengakses catatan orang lain.</li>
      <li>Memakai Fud untuk melanggar hukum.</li>
    </ul>

    <h2>Layanan apa adanya</h2>
    <p>
      Fud tersedia apa adanya, tanpa jaminan apa pun. Kami bisa mengubah, menghentikan sementara,
      atau menutup fitur kapan saja.
    </p>

    <h2>Penghentian</h2>
    <p>
      Kamu bisa berhenti kapan saja: putuskan Gmail di Pengaturan dan minta penghapusan data melalui
      email. Kami bisa menangguhkan atau menutup aksesmu jika kamu melanggar ketentuan ini, atau
      jika kami menutup Fud.
    </p>

    <h2>Batas tanggung jawab</h2>
    <p>
      Sejauh diizinkan hukum, monosodiums tidak bertanggung jawab atas kerugian tidak langsung,
      kehilangan data, atau kehilangan keuntungan akibat pemakaian Fud. Tanggung jawab total kami
      tidak melebihi jumlah yang kamu bayar kepada kami untuk Fud dalam 12 bulan terakhir.
    </p>

    <h2>Hukum yang berlaku</h2>
    <p>
      Ketentuan ini tunduk pada hukum Republik Indonesia. Kita menyelesaikan sengketa lebih dulu
      dengan musyawarah, lalu di pengadilan Indonesia. Jika versi bahasa berbeda, versi Bahasa
      Indonesia yang berlaku.
    </p>

    <h2>Perubahan</h2>
    <p>
      Kami memperbarui halaman ini dan tanggal berlakunya. Memakai Fud setelah perubahan berarti
      kamu menyetujuinya.
    </p>

    <h2>Kontak</h2>
    <p><a href="mailto:{contact}">{contact}</a></p>
  {/snippet}

  {#snippet en()}
    <h1>Terms of Service</h1>
    <p>Effective 16 December 2026</p>

    <h2>The service</h2>
    <p>
      monosodiums operates Fud, a personal spending tracker. By using Fud, you accept these terms
      and the <a href={resolve("/privacy")}>Privacy Policy</a>.
    </p>

    <h2>Your account</h2>
    <p>
      You are responsible for your account, the Gmail access you grant, and the AI assistants you
      connect, including what those assistants do in your record. Keep your account email secure.
    </p>

    <h2>No financial advice</h2>
    <p>
      Fud only tracks. It gives no financial, tax, or investment advice. Records can be wrong,
      incomplete, or late. Check them against your bank before you make decisions.
    </p>

    <h2>Acceptable use</h2>
    <ul>
      <li>Do not connect another person’s Gmail or account without their permission.</li>
      <li>Do not disrupt, overload, or break Fud’s security.</li>
      <li>Do not access another person’s record.</li>
      <li>Do not use Fud to break the law.</li>
    </ul>

    <h2>As-is service</h2>
    <p>
      Fud is provided as is, without warranty of any kind. We may change, pause, or close features
      at any time.
    </p>

    <h2>Termination</h2>
    <p>
      You can stop at any time: disconnect Gmail in Settings and request deletion by email. We may
      suspend or end your access if you break these terms, or if we shut Fud down.
    </p>

    <h2>Limitation of liability</h2>
    <p>
      To the extent the law allows, monosodiums is not liable for indirect losses, lost data, or
      lost profits from using Fud. Our total liability does not exceed what you paid us for Fud in
      the last 12 months.
    </p>

    <h2>Governing law</h2>
    <p>
      The laws of the Republic of Indonesia govern these terms. We settle disputes first by
      good-faith discussion, then in the courts of Indonesia. If the language versions differ, the
      Indonesian version prevails.
    </p>

    <h2>Changes</h2>
    <p>We update this page and its effective date. Using Fud after a change means you accept it.</p>

    <h2>Contact</h2>
    <p><a href="mailto:{contact}">{contact}</a></p>
  {/snippet}
</LegalPage>
