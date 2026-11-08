<script lang="ts">
  import { untrack } from "svelte";

  import { groups, type GroupId } from "../../../domain/groups";
  import { readPreferencesInput, type OwnerPreferences } from "../../../domain/preferences";

  import { groupLabel, getNota } from "./context";

  import BigPaymentHelp from "./BigPaymentHelp.svelte";

  import styles from "../../../app/nota/nota.module.css";

  let {
    preferences,
    onboarding,
    onSaved,
  }: {
    preferences: OwnerPreferences;
    onboarding: boolean;
    onSaved: () => void;
  } = $props();
  const nota = getNota();
  let { live } = $derived(nota);
  let selected = $state<GroupId[]>(untrack(() => [...preferences.groups]));
  let amount = $state(
    untrack(() =>
      (preferences.bigThresholdMinor / 100).toLocaleString("id-ID", { maximumFractionDigits: 2 }),
    ),
  );
  let busy = $state(false);
  let error = $state<string | null>(null);
  let validAmount = $derived(/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(amount));
  let [rupiah, fraction = ""] = $derived(amount.replaceAll(".", "").split(","));
  let minor = $derived(validAmount ? Number(rupiah) * 100 + Number(fraction.padEnd(2, "0")) : NaN);
</script>

<form
  class={styles.preferences}
  onsubmit={async (event) => {
    event.preventDefault();
    if (busy || !live.setPreferences) return;
    const input = readPreferencesInput({ bigThresholdMinor: minor, groups: selected });
    if (!input) {
      error =
        selected.length === 0
          ? "Pilih setidaknya satu kategori."
          : "Masukkan batas rupiah lebih dari nol, dengan maksimal dua angka desimal.";
      return;
    }
    busy = true;
    error = null;
    try {
      await live.setPreferences(input);
      onSaved();
    } catch {
      error = "Pengaturan belum tersimpan. Coba lagi.";
    } finally {
      busy = false;
    }
  }}
>
  <fieldset class={styles.preferenceField} disabled={busy}>
    <legend>Kategori pilihanmu</legend>
    <div class={styles.groupChoices}>
      {#each groups as { id } (id)}
        <label class={styles.groupChoice}>
          <input
            type="checkbox"
            checked={selected.includes(id)}
            onchange={(event) => {
              selected = event.currentTarget.checked
                ? [...selected, id]
                : selected.filter((group) => group !== id);
            }}
          />
          {groupLabel(id)}
        </label>
      {/each}
    </div>
  </fieldset>
  <fieldset class={styles.preferenceField} disabled={busy}>
    <legend>
      <label for="big-threshold">Batas pembayaran besar</label>
    </legend>
    <div class={styles.threshold}>
      <span aria-hidden="true">Rp</span>
      <input
        id="big-threshold"
        inputmode="decimal"
        autocomplete="off"
        value={amount}
        aria-describedby={error ? "preferences-error" : undefined}
        aria-invalid={error !== null}
        oninput={(event) => {
          amount = event.currentTarget.value;
        }}
      />
      <BigPaymentHelp threshold={preferences.bigThresholdMinor} />
    </div>
  </fieldset>

  {#if error}
    <p id="preferences-error" class={styles.failure} role="alert">
      {error}
    </p>
  {/if}

  <div class={styles.settingsActions}>
    <button type="submit" class={styles.button} disabled={busy} aria-busy={busy}>
      {busy ? "Menyimpan…" : onboarding ? "Lanjutkan" : "Simpan pengaturan"}
    </button>
  </div>
</form>
