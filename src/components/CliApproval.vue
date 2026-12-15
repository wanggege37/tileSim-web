<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { accountApi, cliPairingFlag, httpTrial } from "../stores/auth";

const origin = location.origin;
const username = window.tilesimAccount?.username;
const route = useRoute();
const router = useRouter();
const command = ["node tilesim-cli/tools/tilesim-cli/tilesim.mjs --base-url", origin, cliPairingFlag, "auth login"]
  .filter(Boolean)
  .join(" ");
const agent = ref(false);
const challenge = ref("");
const manage = ref(false);
const busy = ref(false);
const result = ref("");
const failed = ref(false);

watch(
  () => route.hash,
  (hash) => {
    const match = /^#agent=([a-f0-9]{64})$/.exec(hash);
    agent.value = !!match;
    challenge.value = match?.[1] ?? "";
    manage.value = false;
    result.value = "";
  },
  { immediate: true },
);

async function authorize(revoke: boolean) {
  if (busy.value) return;
  busy.value = true;
  failed.value = false;
  result.value = "";
  try {
    if (revoke) {
      const response = await accountApi.revokeAllCli();
      result.value = "已撤销本账号的全部 CLI 授权，共 " + response.revoked + " 项。";
    } else {
      const response = await accountApi.approveCli({
        challenge: challenge.value.trim(),
        scope: manage.value ? "manage" : "read",
      });
      const time = new Date(response.expires_at).toLocaleTimeString("zh-CN", { hour12: false });
      result.value =
        (response.scope === "read" ? "已授权只读访问" : "已授权管理本人运行") +
        "，有效至 " +
        time +
        (agent.value ? "。Agent 现在可以执行所选范围内的命令。" : "。请返回终端核对账号。");
    }
    manage.value = false;
    challenge.value = "";
    if (agent.value) {
      const message = result.value;
      await router.replace({ hash: "" });
      result.value = message;
    }
  } catch (error) {
    failed.value = true;
    result.value = error instanceof Error ? error.message : "操作失败，请重试。";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <article class="cli-access">
    <p>
      当前账号 <strong>{{ username }}</strong> · 个人工作区
    </p>
    <p v-if="httpTrial" class="warning">
      HTTP 未加密，工具包、授权凭据和结果可能被截取或篡改。仅在可信内网处理非敏感数据。
    </p>
    <p v-if="result" :role="failed ? 'alert' : 'status'">{{ result }}</p>
    <template v-if="!agent">
      <p>在解压目录运行下方命令，2 分钟内填入本终端显示的配对码。</p>
      <pre><code>{{ command }}</code></pre>
    </template>
    <template v-else>
      <h3>确认 Agent 访问</h3>
      <p class="warning">
        只批准你刚刚发起的任务。授权后，生成此链接的进程即可使用当前账号的权限。请勿批准他人转发的链接。
      </p>
    </template>
    <form @submit.prevent="authorize(false)">
      <label for="cli-code">{{ agent ? "Agent 配对码" : "终端配对码" }}</label>
      <input
        id="cli-code"
        v-model.trim="challenge"
        :readonly="agent"
        required
        pattern="[a-f0-9]{64}"
        maxlength="64"
        placeholder="粘贴终端显示的 64 位配对码"
        autocomplete="off"
        spellcheck="false"
        :disabled="busy"
      />
      <label class="manage"
        ><input v-model="manage" type="checkbox" :disabled="busy" />
        允许提交实验、改名、取消和删除本人的运行
      </label>
      <p>默认只读，可查看本人运行、报告、回放和工件。授权最长 10 分钟，不含管理后台或他人数据。</p>
      <div class="actions">
        <button type="submit" class="button button--primary" :disabled="busy || !/^[a-f0-9]{64}$/.test(challenge)">
          {{
            agent
              ? manage
                ? "允许 Agent 管理本人运行"
                : "允许 Agent 只读访问"
              : manage
                ? "授权管理本人运行"
                : "授权只读访问"
          }}
        </button>
        <button type="button" class="button button--ghost" :disabled="busy" @click="authorize(true)">
          撤销全部 CLI 授权
        </button>
      </div>
    </form>
    <h3 v-if="!agent">终端配对完成后</h3>
    <p v-if="!agent">
      核对账号和权限后输入 <code>confirm</code>，用 <code>site doctor</code> 检查站点，再用
      <code>run list</code> 查看记录。输入 <code>exit</code> 结束授权。网页退出也会撤销该会话签发的授权。
    </p>
  </article>
</template>

<style scoped>
.cli-access {
  min-width: 0;
  font-size: 14px;
  line-height: 1.65;
}
.warning {
  padding: 10px 14px;
  background: #fff2d9;
  color: #713c00;
  border-left: 3px solid #bd7612;
}
.actions,
.manage {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
h3 {
  font-size: 16px;
  margin: 24px 0 6px;
}
p {
  margin: 8px 0;
}
pre,
#cli-code {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--control-bg);
  color: inherit;
  font:
    13px/1.5 Consolas,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
#cli-code {
  margin: 6px 0 12px;
}
.actions {
  margin-top: 16px;
}
[role="alert"] {
  color: var(--danger);
}
</style>
