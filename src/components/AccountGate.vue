<script setup lang="ts">
import { ref } from "vue";
import { sha256Hex } from "../lib/sha256";
import { accountApi, httpTrial } from "../stores/auth";

const emit = defineEmits<{ authenticated: [] }>();
type Mode = "register" | "login" | "reset";
const mode = ref<Mode>("register");
const title = { register: "创建账号", login: "欢迎回来", reset: "找回账号" };
const description = {
  register: "只需设置用户名和密码，即可开始仿真实验。",
  login: "登录后继续查看你的实验和报告。",
  reset: "请通过研究所内部渠道联系运维核实身份。只提供用户名和本页的申请编号，无需提供密码。",
};
const submitText = { register: "注册并登录", login: "登录", reset: "重置密码并登录" };
const requestId = ref("");
const repeatPassword = ref("");
let proof = "";
const username = ref("");
const password = ref("");
const busy = ref(false);
const error = ref("");

function switchMode(next: Mode) {
  mode.value = next;
  password.value = repeatPassword.value = error.value = requestId.value = proof = "";
}

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

async function startReset() {
  switchMode("reset");
  busy.value = true;
  try {
    proof = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const bytes = new TextEncoder().encode("tilesim-reset-v1:" + proof);
    requestId.value = "reset-" + sha256Hex(bytes);
  } catch {
    error.value = "无法生成申请编号，请使用支持安全随机数的浏览器。";
  } finally {
    busy.value = false;
  }
}

async function submit() {
  if (busy.value) return;
  error.value = "";
  busy.value = true;
  try {
    const credentials = { username: username.value.trim(), password: password.value };
    if (mode.value === "reset") {
      if (!requestId.value || !proof) return;
      if (password.value !== repeatPassword.value) {
        error.value = "两次输入的新密码不一致。";
        return;
      }
      await accountApi.resetPersonalPassword({ ...credentials, reset_proof: proof });
      proof = requestId.value = repeatPassword.value = "";
    } else if (mode.value === "register") await accountApi.registerPersonalAccount(credentials);
    else await accountApi.loginPersonalAccount(credentials);
    password.value = "";
    emit("authenticated");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "无法连接 TileSim 服务。";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="auth-page">
    <form class="auth-card" @submit.prevent="submit">
      <div class="auth-brand">TS</div>
      <p class="auth-eyebrow">TileSim · 研究所内网</p>
      <h1>{{ title[mode] }}</h1>
      <p v-if="httpTrial" class="trial-warning">
        内网 HTTP 试用 ·
        连接未加密。密码、登录会话和仿真结果可能被他人读取或篡改。请使用全新的临时密码，勿提交敏感数据。
      </p>
      <p class="auth-intro">{{ description[mode] }}</p>
      <template v-if="mode === 'reset' && requestId">
        <label for="reset-id">申请编号</label>
        <textarea
          id="reset-id"
          readonly
          rows="3"
          :value="requestId"
          @focus="($event.target as HTMLTextAreaElement).select()"
        />
        <p v-if="httpTrial" class="trial-warning">
          内网 HTTP 试用 ·
          连接未加密。密码、登录会话和仿真结果可能被他人读取或篡改。请使用全新的临时密码，勿提交敏感数据。
        </p>
        <p class="auth-intro">
          请保持此页打开。运维批准后，旧密码和所有登录会话立即失效，管理权限会撤销。请在批准后 15
          分钟内完成重置。刷新或关闭页面后需重新申请。
        </p>
      </template>
      <label for="account-name">用户名</label>
      <input
        id="account-name"
        v-model="username"
        autocomplete="username"
        minlength="1"
        maxlength="40"
        required
        autofocus
      />
      <label for="account-password">{{ mode === "reset" ? "新密码" : "密码" }}</label>
      <input
        id="account-password"
        v-model="password"
        :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
        placeholder="至少 8 个字符"
        type="password"
        minlength="8"
        maxlength="128"
        required
      />
      <template v-if="mode === 'reset'">
        <label for="confirm-password">再次输入新密码</label>
        <input
          id="confirm-password"
          v-model="repeatPassword"
          autocomplete="new-password"
          type="password"
          minlength="8"
          maxlength="128"
          required
        />
      </template>
      <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
      <button class="auth-submit" :disabled="busy || (mode === 'reset' && !requestId)">
        {{ busy ? "请稍候…" : submitText[mode] }}
      </button>
      <button
        class="auth-switch"
        :disabled="busy"
        type="button"
        @click="switchMode(mode === 'login' ? 'register' : 'login')"
      >
        {{ mode === "register" ? "已有账号？直接登录" : mode === "reset" ? "返回登录" : "还没有账号？立即注册" }}
      </button>
      <button v-if="mode === 'login'" class="auth-switch" :disabled="busy" type="button" @click="startReset">
        忘记密码？
      </button>
      <p class="auth-note">报告与工件仅自己可见，管理员可查看运行摘要。</p>
    </form>
  </main>
</template>

<style scoped>
.auth-page {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 28px;
  background: radial-gradient(ellipse at 20% 8%, #dcece8 0, transparent 42%), #f6f6f1;
  color: #182e31;
  font-family: Inter, "Segoe UI", sans-serif;
}
.auth-card {
  width: min(100%, 416px);
  display: grid;
  gap: 13px;
  padding: 38px;
  border: 1px solid #dde4de;
  border-radius: 14px;
  background: #fffefa;
  box-shadow: 0 18px 64px #213b3013;
}
.auth-brand {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: #183d38;
  color: #e5f3e9;
  font-weight: 800;
  letter-spacing: -0.08em;
}
.auth-eyebrow {
  margin: 6px 0 -10px;
  color: #638076;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
h1 {
  margin: 0;
  font-size: 27px;
  letter-spacing: -0.04em;
}
.trial-warning {
  margin: 0;
  padding: 10px 12px;
  border-left: 3px solid #bd7612;
  background: #fff2d9;
  color: #713c00;
  font-size: 13px;
  line-height: 1.6;
}
.auth-intro {
  margin: 0 0 8px;
  color: #627171;
  font-size: 14px;
  line-height: 1.6;
}
label {
  font-size: 13px;
  font-weight: 650;
}
#reset-id {
  background: transparent;
  color: inherit;
  border: 1px solid #93ada7;
  border-radius: 7px;
  padding: 10px;
  resize: none;
  font: 14px/1.45 monospace;
  overflow-wrap: anywhere;
  user-select: all;
}
.auth-card input {
  height: 44px;
  padding: 0 12px;
  border: 1px solid #d8dfd9;
  border-radius: 7px;
  background: #fff;
  font: inherit;
}
.auth-card input:focus {
  outline: 2px solid #9bd6be;
  outline-offset: 1px;
}
.auth-submit {
  height: 46px;
  margin-top: 7px;
  border: 0;
  border-radius: 7px;
  background: #194941;
  color: white;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.auth-submit:disabled {
  opacity: 0.6;
  cursor: wait;
}
.auth-switch {
  border: 0;
  background: transparent;
  color: #28665a;
  font: inherit;
  cursor: pointer;
}
.auth-note,
.auth-error {
  margin: 3px 0 0;
  font-size: 12px;
}
.auth-note {
  color: #7a8580;
}
.auth-error {
  color: #9d2f2f;
}
@media (prefers-color-scheme: dark) {
  .auth-page {
    background: radial-gradient(ellipse at 20% 8%, #26433f 0, transparent 45%), #111b1d;
    color: #e8efeb;
  }
  .auth-card {
    border-color: #324442;
    background: #182527;
    box-shadow: 0 18px 64px #0004;
  }
  .auth-intro,
  .auth-note {
    color: #a4b5ae;
  }
  .auth-brand,
  .auth-submit {
    background: #9bd6be;
    color: #123d34;
  }
  .auth-card input {
    border-color: #485c57;
    background: #111b1d;
    color: #e8efeb;
  }
  .auth-switch {
    color: #a4d9c3;
  }
}
@media (max-width: 480px) {
  .auth-card {
    padding: 28px 22px;
  }
}
</style>
