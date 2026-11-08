<script lang="ts">
  import { aiSettings, type AiSettings, type AiGrant } from "../../../domain/ai";
  import { read } from "../data";
  import { groupLabel } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let data = $state<AiSettings | null>(null);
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
  async function save(path: string, body: object) {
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
          response.status === 409
            ? "Kategori sudah berubah. Muat ulang sebelum membatalkan perubahan."
            : "Perubahan belum tersimpan. Coba lagi.";
        return;
      }
      saved = true;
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

<section class={styles.settingsSection}>
  <h2 class={styles.slipTitle}>Akses AI</h2>

  {#if data?.mcpUrl}
    <p class={styles.rule}>
      Tambahkan alamat ini sebagai koneksi MCP di aplikasi AI milikmu. Data yang dibaca akan
      dibagikan ke aplikasi AI tersebut.
    </p>
    <p class={styles.aiUrl}>
      <code>{data.mcpUrl}</code>
    </p>
  {/if}

  {#if !data && !error}
    <p role="status">Memuat akses AI…</p>
  {/if}

  {#if data && !data.mcpUrl}
    <p class={styles.rule}>Koneksi AI belum dikonfigurasi.</p>
  {/if}

  {#if data?.mcpUrl && data.grants.length === 0}
    <p class={styles.rule}>Belum ada koneksi AI.</p>
  {/if}

  {#if data && data.grants.length > 0}
    <p class={styles.rule}>
      Izin ubah kategori mencakup transaksi lama dan baru Payee. Persetujuan tiap tindakan mengikuti
      pengaturan aplikasi AI.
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
        <span>Izin akses</span>
        <select
          value={grant.access}
          onchange={(event) => {
            const value = event.currentTarget.value;
            if (value === "read" || value === "write" || value === "revoked")
              void save("access", {
                consentId: grant.consentId,
                access: value satisfies AiGrant["access"],
              });
          }}
        >
          <option value="read">Baca data</option>
          <option value="write">Baca & ubah kategori</option>
          <option value="revoked">Putuskan akses</option>
        </select>
      </label>
    </fieldset>
  {/each}

  {#if data && data.batches.length > 0}
    <h3 class={styles.slipTitle}>Riwayat kategori</h3>

    {#each data.batches as batch (batch.id)}
      <details class={styles.aiDetails}>
        <summary>
          {batch.changes.length} kategori ·{" "}
          {new Date(batch.createdAt).toLocaleDateString("id-ID")}
          {batch.consentId ? " · AI" : " · Fud"}
        </summary>
        <ul>
          {#each batch.changes as change (change.payeeKey)}
            <li>
              {change.payeeKey}: {groupLabel(change.from)} → {groupLabel(change.to)}
            </li>
          {/each}
        </ul>
        <button
          class={styles.button}
          data-quiet=""
          disabled={busy}
          onclick={() => void save("undo", { id: batch.id })}
        >
          Batalkan perubahan
        </button>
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
