<script lang="ts">
  // Square crops of mascot-hug-v1, mascot-welcome-v1 and mascot, with the wave marks lifted out.
  import hug from "./mascot/hug.webp";
  import seated from "./mascot/seated.webp";
  import wave from "./mascot/wave.webp";

  let { mood }: { mood: "quiet" | "active" | "usual" | "above" | "new" } = $props();
  const pose = $derived(mood === "quiet" ? seated : mood === "new" ? hug : wave);
  let loaded = $state<string>();
</script>

<span
  aria-hidden="true"
  class:faceLeft={pose !== seated}
  class:delivery={mood === "new" && loaded === pose}
>
  <img src={pose} alt="" width="384" height="384" onload={() => (loaded = pose)} />
  {#if loaded === pose}
    <svg
      viewBox="0 0 384 384"
      fill="none"
      stroke="#42162a"
      stroke-width="5"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      {#if mood === "quiet"}
        <path d="M160 181l0 1M253 185l0 1" stroke="#fc9d93" stroke-width="34" />
        <path d="M148 180q10 14 23 1M242 184q10 14 23 1" stroke-width="6" />
        <g class="butterfly">
          <path
            fill="#fff4bc"
            d="M60 188C38 196 22 176 38 171C13 147 44 136 59 175C64 135 97 139 81 165C100 169 85 194 60 188Z"
          />
          <path
            fill="#f9af39"
            d="M59 185Q42 183 45 170Q53 168 59 181Q64 166 74 166Q80 177 59 185"
            stroke="none"
          />
          <path d="M60 188L59 176M59 176Q58 166 51 163M59 176Q60 166 65 162" stroke-width="4" />
        </g>
      {:else if mood === "new"}
        <!-- The near hoof wraps over the receipt. -->
        <path
          fill="#fff9eb"
          d="M263 228L286 131L304 145L325 139L342 154L366 149L330 307L311 292L290 299L272 285L249 293L253 275C307 255 307 210 263 228Z"
        />
        <path d="M296 168l45 11M292 186l30 7M290 259l31 7" />
        <path stroke="var(--mascot-mark)" d="M328 115l8-18M344 124l15-11" />
      {:else if mood === "above"}
        <path d="M241 172v1" stroke="#fc9a8c" stroke-width="30" />
        <g class="lens">
          <path d="M283 181l27 12" stroke-width="18" />
          <path d="M282 181l27 12" stroke="#e89e31" stroke-width="8" />
          <circle cx="245" cy="166" r="35" fill="#fff9eb" fill-opacity=".38" stroke-width="6" />
          <ellipse cx="241" cy="172" rx="9" ry="15" fill="#42162a" stroke="none" />
          <path d="M249 143q14 3 17 16" stroke="#fff9eb" stroke-width="6" />
        </g>
      {:else if mood === "usual"}
        <path d="M153 182v1M241 172v1" stroke="#fc9a8c" stroke-width="30" />
        <path d="M142 185q8-19 22-3M231 175q8-19 21-3" stroke-width="6" />
        <path
          class="note"
          stroke="var(--mascot-mark)"
          fill="var(--mascot-mark)"
          d="M330 147l5-35q-11 9-22 12q13 2 18-3l-5 25c-3 14 24 19 21 7q-3-9-17-6Z"
        />
      {:else}
        <path
          class="wave"
          stroke="var(--mascot-mark)"
          d="M335 164q3-9 9-15M344 171l13-10M350 179l13-4"
        />
      {/if}
    </svg>
  {/if}
</span>

<style>
  span {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    width: 100%;
    aspect-ratio: 1;
    pointer-events: none;
    user-select: none;
  }

  img,
  svg {
    grid-area: 1 / 1;
    width: 100%;
    height: auto;
  }

  .faceLeft > * {
    transform: scaleX(-1);
  }

  @media (prefers-reduced-motion: no-preference) {
    .butterfly,
    .wave,
    .note {
      animation: lift 250ms var(--ease-in-out) 200ms 2 alternate;
    }

    .lens {
      transform-origin: 81% 50%;
      animation: inspect 250ms var(--ease-in-out) 200ms 2 alternate;
    }

    .delivery {
      transform-origin: 51% 94%;
      animation: arrive 250ms var(--ease-out);
    }
  }

  @keyframes lift {
    to {
      transform: translateY(-2%);
    }
  }

  @keyframes inspect {
    to {
      transform: rotate(5deg);
    }
  }

  @keyframes arrive {
    from {
      transform: rotate(-4deg);
    }
  }
</style>
