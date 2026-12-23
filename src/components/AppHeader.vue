<script setup>
import { computed, defineAsyncComponent, ref } from "vue";
import { FileUp, Languages, Menu } from "@lucide/vue";
import { useDashboard } from "../store/dashboard";
import { agentPageDirectory } from "../entities/navigation/model";
import { useI18n } from "../i18n";
import AppearanceToggle from "./AppearanceToggle.vue";
import { pageIcons } from "./page-icons";
import ModalDialog from "./ModalDialog.vue";
import { httpTrial, personalLogout } from "../stores/auth";
const AdminRunList = defineAsyncComponent(() => import("./AdminRunList.vue"));
const adminOpen = ref(false);
const profileOpen = ref(false);
const account = globalThis.window?.tilesimAccount;
const isPersonal = import.meta.env.MODE === "personal";

const { state, currentTitle, importFiles, notify } = useDashboard();
const { isEnglish, t, toggleLocale } = useI18n();
const importInput = ref(null);
const pageRun = computed(
  () => agentPageDirectory.find((page) => page.page_id === state.view)?.supports_run && state.runId,
);

async function onImport(event) {
  const files = [...(event.target.files || [])];
  if (!files.length) return;
  try {
    await importFiles(files);
  } catch (error) {
    notify(t("导入失败：{message}", { message: error.message }), "danger");
  } finally {
    event.target.value = "";
  }
}
</script>

<template>
  <header class="app-header">
    <button class="icon-button mobile-only" :aria-label="t('打开导航')" @click="state.mobileNavOpen = true">
      <Menu :size="21" />
    </button>
    <div class="page-heading">
      <span class="page-emblem" aria-hidden="true"><component :is="pageIcons[state.view]" :size="20" /></span>
      <h1>{{ state.view === "experiment" ? t("确认并运行") : t(currentTitle) }}</h1>
      <span v-if="pageRun" class="page-run" :title="`${t('当前运行')} · ${pageRun}`"
        ><span class="visually-hidden">{{ t("当前运行") }} · </span>{{ pageRun }}</span
      >
    </div>
    <div class="header-actions">
      <slot />
      <template v-if="isPersonal && account">
        <strong v-if="httpTrial" title="请勿提交敏感数据">HTTP 未加密</strong>
        <button v-if="account.can_review_runs" class="button button--ghost" type="button" @click="adminOpen = true">
          管理后台
        </button>
        <button class="button button--ghost" type="button" :title="account.username" @click="profileOpen = true">
          {{ account.username.slice(0, 12) }}
        </button>
        <ModalDialog :open="profileOpen" title="个人账号" @close="profileOpen = false">
          <div class="modal-form">
            <strong>{{ account.username }}</strong>
            <label>账号 ID<input readonly :value="account.user_id" @focus="$event.target.select()" /></label>
            <p>个人工作区只显示自己的运行。运行管理员可查看全站运行摘要。</p>
            <a href="/skill">下载 Skill 包</a>
          </div>
        </ModalDialog>
        <ModalDialog
          v-if="account.can_review_runs"
          :open="adminOpen"
          wide
          title="管理后台 · 全部运行"
          @close="adminOpen = false"
        >
          <AdminRunList v-if="adminOpen" :user-id="account.user_id" />
        </ModalDialog>
      </template>
      <button
        v-if="isPersonal"
        class="button button--ghost"
        type="button"
        @click="personalLogout().catch(() => notify('退出失败，请重试。', 'danger'))"
      >
        退出
      </button>
      <AppearanceToggle />
      <button
        class="button button--ghost language-toggle"
        type="button"
        :aria-label="isEnglish ? t('切换到中文') : t('切换到英文')"
        :title="isEnglish ? t('切换到中文') : t('切换到英文')"
        @click="toggleLocale"
      >
        <Languages :size="16" />
        <span>{{ isEnglish ? "中文" : "EN" }}</span>
      </button>
      <button class="button button--ghost" type="button" :aria-label="t('导入报告')" @click="importInput?.click()">
        <FileUp :size="16" aria-hidden="true" />
        <span class="desktop-label">{{ t("导入报告") }}</span>
      </button>
      <input ref="importInput" type="file" accept="application/json,.json" multiple hidden @change="onImport" />
    </div>
  </header>
</template>
