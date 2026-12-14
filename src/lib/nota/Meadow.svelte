<script lang="ts">
  import DailyMascot from "./DailyMascot.svelte";
  import type { dailyMood } from "../../../app/daily";
  let { mood }: { mood: ReturnType<typeof dailyMood> } = $props();
</script>

<div class="scene" aria-hidden="true">
  <svg class="sky" viewBox="0 0 410 244" fill="none">
    <circle cx="305" cy="66" r="37" fill="light-dark(#ffce56,#ffdf95)" />
    <circle cx="320" cy="53" r="30" fill="light-dark(transparent,#1c1817)" />
    <g fill="light-dark(#f5e9ce,#3e322e)">
      <path d="M24 93q0-11 14-12c1-26 40-29 45 0q18-4 19 12z" />
      <path d="M290 106q2-15 18-14q3-18 17-16c6-31 56-21 51 11q24-1 24 19z" />
    </g>
    <g stroke="light-dark(#9c7336,#ffdc8e)" stroke-linecap="round" stroke-width="3">
      <path d="M109 31q10-2 14 6q2-7 12-9M77 48q7-1 10 5q1-5 9-6" />
      <path d="M371 33v12m-6-6h12M45 129v8m-4-4h8" />
    </g>
    <path
      fill="light-dark(#f6dfa1,#473622)"
      d="M10 201q48-79 143-41q80 26 125-9t117 42q-140 71-385 8"
    />
    <path
      fill="light-dark(#ffd971,#78562e)"
      d="M1 209q123-52 218-26t187 11c-2 36-100 47-186 45S22 235 1 209"
    />
    <ellipse cx="202" cy="214" rx="76" ry="8" fill="light-dark(#e9b854,#533b26)" />
    <g stroke="light-dark(#b27729,#e9c479)" stroke-width="3" stroke-linecap="round">
      <path d="M54 200l-4-7m10 8 4-10m42 27 10 1m181 2 7-1m31-16-4-7m11 6 4-9" />
    </g>
    {#each [[95, 184], [305, 191], [365, 182]] as [x, y] (x)}
      <g transform={`translate(${x} ${y})`}
        ><path
          d="M0 0v15m0-5-6-5"
          stroke="light-dark(#7b7d38,#bdd492)"
          stroke-linecap="round"
          stroke-width="3"
        />
        <path
          d="M0-4C-6-14-13-4-6 0C-14 6-4 11 0 5C6 13 13 4 6 0C13-7 4-12 0-4"
          fill="#fffdf1"
        /><circle r="3.4" fill="#e59a41" /></g
      >
    {/each}
  </svg>
  <div class="pig"><DailyMascot {mood} /></div>
</div>

<style>
  .scene {
    position: relative;
    aspect-ratio: 410/244;
    pointer-events: none;
  }
  .sky {
    display: block;
    width: 100%;
  }
  .pig {
    position: absolute;
    width: 47%;
    bottom: 10%;
    left: 26%;
  }
</style>
