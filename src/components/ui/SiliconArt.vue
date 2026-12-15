<script setup lang="ts">
import { ref } from "vue";
import { Pause, Play } from "@lucide/vue";

defineProps<{ playLabel: string; pauseLabel: string; centered?: boolean }>();
const paused = ref(false);
</script>

<template>
  <div class="silicon-art" :class="{ 'is-paused': paused, 'is-centered': centered }">
    <div class="silicon-board" aria-hidden="true">
      <div class="silicon-package"></div>
    </div>
    <button
      type="button"
      :aria-label="paused ? playLabel : pauseLabel"
      :title="paused ? playLabel : pauseLabel"
      @click="paused = !paused"
    >
      <component :is="paused ? Play : Pause" :size="13" fill="currentColor" />
    </button>
  </div>
</template>

<style scoped>
.silicon-art {
  position: absolute;
  inset: 0 0 0 auto;
  width: 62%;
  overflow: hidden;
  border-top-right-radius: var(--radius-panel);
  mask-image: linear-gradient(90deg, transparent, black 33%);
  pointer-events: none;
}
.silicon-board {
  position: absolute;
  width: min(66cqi, 940px);
  aspect-ratio: 8 / 3;
  left: 59%;
  top: 50%;
  transform: translate(-61.75%, -50%);
  background: url("../../assets/fabric.webp") center / contain no-repeat;
  mask-image: linear-gradient(to right, transparent, black 29%, black 95%, transparent);
}
.silicon-board::before,
.silicon-package {
  position: absolute;
  inset: 0;
}
.silicon-board::before {
  content: "";
  background: linear-gradient(110deg, transparent 36%, #b4ecffb5, transparent 64%) 140% 50% / 340% 100%;
  mask: url("../../assets/fabric.webp") center / contain no-repeat;
  mix-blend-mode: color-dodge;
  animation: circuit-wave 6s ease-in-out infinite;
}
.silicon-package {
  background: url("../../assets/silicon.webp") center / contain no-repeat;
  animation: float-package 5s ease-in-out infinite;
}
.silicon-art button {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  position: absolute;
  bottom: 16px;
  right: 18px;
  color: #e1ecff;
  border: 1px solid #cadcff47;
  background: #12245680;
  border-radius: 50%;
  padding: 0;
  cursor: pointer;
  pointer-events: auto;
}
.silicon-art button:hover {
  background: #445cbc;
}
.silicon-art.is-paused .silicon-package,
.silicon-art.is-paused .silicon-board::before {
  animation-play-state: paused;
}
@keyframes float-package {
  0%,
  100% {
    transform: translateY(4px);
  }
  50% {
    transform: translateY(-5px);
  }
}
@keyframes circuit-wave {
  0% {
    background-position-x: 120%;
  }
  72%,
  100% {
    background-position-x: -20%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .silicon-art button,
  .silicon-board::before {
    display: none;
  }
  .silicon-package {
    animation: none;
  }
}
@container (max-width: 800px) {
  .silicon-art {
    width: 48%;
    mask-image: linear-gradient(90deg, transparent, black 26%);
  }
  .silicon-board {
    left: 53%;
    width: 58cqi;
  }
}
@container (max-width: 560px) {
  .silicon-art {
    display: none;
  }
}
.silicon-art.is-centered {
  display: block;
  width: 100%;
  mask-image: none;
  border-radius: inherit;
}
.is-centered .silicon-board {
  left: 50%;
  top: 48%;
  width: min(166cqi, 125cqh, 1600px);
  mask-image: linear-gradient(transparent, #000 12%, #000 87%, transparent);
}
.is-centered button {
  right: var(--art-inset);
  bottom: var(--art-inset);
  width: 36px;
  height: 36px;
}
</style>
