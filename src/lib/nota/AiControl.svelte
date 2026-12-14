<script lang="ts">
  import { aiSettings, type AiSettings, type AiGrant } from "../../../domain/ai";
  import { defaultPolicy } from "../../../domain/spendingPolicy";
  import { netAmount } from "../../../app/money";
  import { read } from "../data";
  import { groupLabel } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let { embedded = false, onUndo }: { embedded?: boolean; onUndo?: () => void } = $props();
  const dateTime = new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  });
  const limits = [
    ["Sesuai kebiasaan", "usual"],
    ["Di atas kebiasaan", "above"],
    ["Notifikasi", "alert"],
  ] as const;
  let copied = $state(false);
  let data = $state<AiSettings | null>(null);
  const reversible = $derived.by(() => {
    const seen = new Set<string>();
    const ids = new Set<string>();
    for (const batch of data?.batches ?? []) {
      if (!batch.changes.some((change) => seen.has(change.payeeKey))) ids.add(batch.id);
      for (const change of batch.changes) seen.add(change.payeeKey);
    }
    return ids;
  });
  const custom = $derived(
    data?.policy &&
      Object.entries(defaultPolicy).some(
        ([key, value]) => data?.policy?.rules[key as keyof typeof defaultPolicy] !== value,
      )
      ? data.policy
      : undefined,
  );
  let error = $state<string | null>(null);
  let busy = $state(false);
  let reload = $state(0);
  $effect(() => {
    void reload;
    let active = true;
    read<unknown>("ai")
      .then((result) => {
        if (active) {
          data = aiSettings.parse(result);
          error = null;
        }
      })
      .catch(() => {
        if (active) error = "Akses AI belum termuat. Coba muat ulang.";
      });
    return () => {
      active = false;
    };
  });
  async function save(
    path: "ask-access" | "merchants" | "access" | "undo" | "reset-rules" | "undo-rules",
    body: object,
  ) {
    busy = true;
    error = null;
    let saved = false;
    try {
      const response = await fetch(`/api/fud/ai/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        error =
          response.status === 409 && path !== "undo"
            ? "Pengaturan sudah berubah. Muat ulang akses AI."
            : response.status === 409
              ? "Kategori sudah berubah. Muat ulang sebelum membatalkan perubahan."
              : "Perubahan belum tersimpan. Coba lagi.";
        return;
      }
      saved = true;
      if (path !== "access") onUndo?.();
      data = aiSettings.parse(await read<unknown>("ai"));
    } catch {
      error = saved
        ? "Perubahan tersimpan, tetapi tampilan belum diperbarui. Muat ulang akses AI."
        : "Permintaan belum selesai. Muat ulang sebelum mencoba lagi.";
    } finally {
      busy = false;
    }
  }
</script>

<section class={embedded ? undefined : styles.settingsSection}>
  {#if !embedded}<h2 class={styles.slipTitle}>Akses AI</h2>{/if}

  {#if data?.ask && (data.ask.available || data.ask.mode !== "off")}
    {@const ask = data.ask}
    <fieldset class={styles.preferenceField} disabled={busy}>
      <label class={styles.aiAccess}>
        <input
          type="checkbox"
          checked={ask.mode !== "off"}
          aria-describedby="ask-sharing"
          onchange={(event) => {
            event.currentTarget.checked = ask.mode !== "off";
            void save("ask-access", {
              generation: ask.generation,
              mode: ask.mode === "off" ? "supervised" : "off",
            });
          }}
        />
        <span>Izinkan Tanya Fud memakai DeepSeek</span>
      </label>
      <p id="ask-sharing" class={styles.rule}>
        DeepSeek melalui Sumopod menerima pertanyaanmu dan hasil query: nama penerima, kategori,
        tanggal, dan nominal transaksi. Fud menyimpan percakapan selama 3 hari (1 tahun untuk akun
        berbayar). Untuk pertanyaan lanjutan, DeepSeek menerima hingga 4 tanya jawab terakhir di
        obrolan ini.
      </p>
      {#if ask.mode !== "off"}
        {#each [["supervised", "Supervised", "Fud mengusulkan kategori baru. Kamu menyetujui tiap perubahan."], ["full", "Full access", "Fud langsung menyimpan perubahan kategori. Kamu bisa membatalkannya."]] as const as [mode, label, effect] (mode)}
          <label class={styles.aiAccess}>
            <input
              type="radio"
              name="ask-mode"
              value={mode}
              checked={ask.mode === mode}
              aria-describedby="ask-mode-{mode}"
              onchange={(event) => {
                event.currentTarget.checked = ask.mode === mode;
                void save("ask-access", { generation: ask.generation, mode });
              }}
            />
            <span>{label}</span>
          </label>
          <p id="ask-mode-{mode}" class={styles.rule}>{effect}</p>
        {/each}
      {/if}
    </fieldset>
  {/if}
  {#if data?.merchants && (data.merchants.available || data.merchants.enabled)}
    {@const access = data.merchants}
    <fieldset class={styles.preferenceField} disabled={busy}>
      <label class={styles.aiAccess}>
        <input
          type="checkbox"
          checked={access.enabled}
          aria-describedby="merchant-sharing"
          onchange={(event) => {
            event.currentTarget.checked = access.enabled;
            void save("merchants", {
              generation: access.generation,
              sharePublicBrands: !access.enabled,
            });
          }}
        />
        <span>Kenali jenis usaha otomatis</span>
      </label>
      <p id="merchant-sharing" class={styles.rule}>
        Fud dapat mengirim nama merek dari 100 pembayaran terakhir dan pembayaran baru ke JeV
        melalui Sumopod. Kategori, nominal, dan preferensi tetap di Fud. Matikan untuk menghapus
        hasil pengenalan otomatis.
      </p>
    </fieldset>
  {/if}
  {#if data?.mcpUrl}
    <p class={styles.rule}>
      Tambahkan alamat ini sebagai koneksi MCP di aplikasi AI milikmu. Data yang dibaca akan
      dibagikan ke aplikasi AI tersebut.
    </p>
    <p class={styles.aiUrl}>
      <code>{data.mcpUrl}</code>
    </p>
    <button
      class={styles.chip}
      onclick={async () => {
        if (!data?.mcpUrl) return;
        try {
          await navigator.clipboard.writeText(data.mcpUrl);
          copied = true;
        } catch {
          error = "Salin alamat di atas secara manual.";
        }
      }}>{copied ? "Alamat tersalin" : "Salin alamat MCP"}</button
    >
  {/if}

  {#if !data && !error}
    <p role="status">Memuat akses AI…</p>
  {/if}

  {#if data && !data.mcpUrl}
    <p class={styles.rule}>Koneksi MCP belum dikonfigurasi.</p>
  {/if}

  {#if data?.mcpUrl && data.grants.length === 0}
    <p class={styles.rule}>Belum ada koneksi AI.</p>
  {/if}

  {#if data && data.grants.length > 0}
    <p class={styles.rule}>
      Izin ubah kategori mencakup transaksi lama dan baru untuk penerima yang sama. Persetujuan tiap
      tindakan mengikuti pengaturan aplikasi AI.
    </p>
  {/if}

  {#each data?.grants as grant, index (grant.consentId)}
    <fieldset disabled={busy} class={styles.preferenceField}>
      <legend>Koneksi AI {index + 1}</legend>
      <details class={styles.aiDetails}>
        <summary>Detail koneksi</summary>
        <code>{grant.clientId}</code>
        <p>{new Date(grant.createdAt).toLocaleString("id-ID")}</p>
      </details>
      <label class={styles.aiAccess}>
        <span>Akses transaksi</span>
        <select
          value={grant.access}
          onchange={(event) => {
            const value = event.currentTarget.value;
            event.currentTarget.value = grant.access;
            if (value === "read" || value === "write" || value === "revoked")
              void save("access", {
                consentId: grant.consentId,
                access: value satisfies AiGrant["access"],
                generation: grant.generation,
                allowRules: value !== "revoked" && grant.allowRules,
              });
          }}
        >
          <option value="read">Baca transaksi</option>
          <option value="write">Baca & ubah kategori</option>
          <option value="revoked">Putuskan akses</option>
        </select>
      </label>
      {#if grant.access !== "revoked"}
        <label class={styles.aiAccess}>
          <input
            type="checkbox"
            checked={grant.allowRules}
            onchange={(event) => {
              event.currentTarget.checked = grant.allowRules;
              void save("access", {
                consentId: grant.consentId,
                access: grant.access,
                allowRules: !grant.allowRules,
                generation: grant.generation,
              });
            }}
          />
          <span>Izinkan AI mengubah batas perbandingan dan notifikasi</span>
        </label>
      {/if}
    </fieldset>
  {/each}

  {#if custom}
    {@const rules = custom.rules}
    <details class={styles.aiDetails}>
      <summary>Batas pengeluaran pribadi</summary>
      <p>
        Sesuai kebiasaan hingga selisih {rules.usualPercent}% atau {netAmount(
          rules.usualIdr * 100,
        )}, mana yang lebih besar.
      </p>
      <p>Di atas kebiasaan mulai {rules.abovePercent}% dan {netAmount(rules.aboveIdr * 100)}.</p>
      <p>
        Notifikasi mulai {rules.alertPercent}% dan {netAmount(rules.alertIdr * 100)} di atas kebiasaan
        jika aktif.
      </p>
      <button
        class={styles.button}
        data-quiet=""
        disabled={busy}
        onclick={() => void save("reset-rules", { expectedRevision: custom?.revision })}
        >Kembalikan batas awal</button
      >
    </details>
  {/if}
  {#if data?.policyHistory.length}
    <details class={styles.aiDetails}>
      <summary>Riwayat batas pengeluaran</summary>
      {#each data.policyHistory as change, index (change.revision)}
        {@const connection = data.grants.findIndex((grant) => grant.consentId === change.consentId)}
        <p>
          <strong
            >{change.action === "reset"
              ? "Dikembalikan ke awal"
              : change.action === "undo"
                ? "Dibatalkan"
                : "Diubah"} oleh {change.consentId ? "AI" : "kamu"}</strong
          >{connection >= 0 ? " · Koneksi " + (connection + 1) : ""}<br />
          {dateTime.format(change.createdAt)} WIB
        </p>
        {#each limits as [label, key] (key)}
          {@const before = change.previous}
          {@const after = change.rules}
          {#if before[`${key}Percent`] !== after[`${key}Percent`] || before[`${key}Idr`] !== after[`${key}Idr`]}
            <p>
              {label}<br />{before[`${key}Percent`]}% · {netAmount(before[`${key}Idr`] * 100)} → {after[
                `${key}Percent`
              ]}% · {netAmount(after[`${key}Idr`] * 100)}
            </p>
          {/if}
        {/each}
        {#if index === 0}
          <button
            class={styles.button}
            data-quiet=""
            disabled={busy}
            onclick={() => void save("undo-rules", { expectedRevision: change.revision })}
            >Batalkan perubahan batas</button
          >
        {/if}
      {/each}
    </details>
  {/if}
  {#if data && data.batches.length > 0}
    <h3 class={styles.slipTitle}>Riwayat kategori</h3>

    {#each data.batches as batch (batch.id)}
      <details class={styles.aiDetails}>
        <summary>
          {batch.changes.length} kategori ·
          {dateTime.format(batch.createdAt)} WIB
          {batch.consentId ? " · AI" : " · Fud"}
        </summary>
        <ul>
          {#each batch.changes as change (change.payeeKey)}
            <li>
              {change.payeeKey}: {groupLabel(change.from)} → {groupLabel(change.to)}
            </li>
          {/each}
        </ul>
        {#if reversible.has(batch.id)}
          <button
            class={styles.button}
            data-quiet=""
            disabled={busy}
            onclick={() => void save("undo", { id: batch.id })}
          >
            Batalkan perubahan
          </button>
        {/if}
      </details>
    {/each}
  {/if}

  {#if error}
    <p role="alert" class={styles.failure}>
      {error}
    </p>
  {/if}

  <button
    class={styles.button}
    data-quiet=""
    disabled={busy}
    onclick={() => {
      reload += 1;
    }}
  >
    Muat ulang akses AI
  </button>
</section>
