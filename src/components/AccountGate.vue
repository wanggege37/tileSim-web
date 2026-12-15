<script setup lang="ts">
import { nextTick, ref } from "vue";
import { ArrowLeft, ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole, ShieldAlert, UserRound } from "@lucide/vue";
import AppearanceToggle from "./AppearanceToggle.vue";
import SiliconArt from "./ui/SiliconArt.vue";
import brand from "../assets/tilesim-mark.svg";
import { sha256Hex } from "../lib/sha256";
import { accountApi, httpTrial } from "../stores/auth";

const emit = defineEmits<{ authenticated: [] }>();
type Mode = "register" | "login" | "reset";
const mode = ref<Mode>("login");
const title = { register: "创建账号", login: "欢迎回来", reset: "找回账号" };
const remember = ref(true);
const reveal = ref(false);
const usernameInput = ref<HTMLInputElement>();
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
  reveal.value = false;
  void nextTick(() => usernameInput.value?.focus());
  password.value = repeatPassword.value = error.value = requestId.value = proof = "";
}

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

function startReset() {
  switchMode("reset");
  try {
    proof = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const bytes = new TextEncoder().encode("tilesim-reset-v1:" + proof);
    requestId.value = "reset-" + sha256Hex(bytes);
  } catch {
    error.value = "无法生成申请编号，请使用支持安全随机数的浏览器。";
  }
}

async function submit() {
  if (busy.value) return;
  error.value = "";
  busy.value = true;
  try {
    const credentials = { username: username.value.trim(), password: password.value, remember_me: remember.value };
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
    reveal.value = false;
    emit("authenticated");
  } catch (reason) {
    error.value =
      reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "暂时无法连接 TileSim，请稍后重试。";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="auth-page">
    <section class="auth-visual" aria-label="TileSim 仿真平台">
      <div class="brand"><img :src="brand" alt="" width="38" height="38" />TileSim</div>
      <SiliconArt centered play-label="播放芯片动画" pause-label="暂停芯片动画" />
      <div class="visual-copy">
        <h2>推理与网络仿真平台</h2>
        <p>从请求调度到网络传输，追踪一次推理的完整执行过程。</p>
      </div>
    </section>
    <section class="auth-content" aria-labelledby="account-heading">
      <div class="auth-toolbar">
        <div class="brand"><img :src="brand" alt="" width="30" height="30" />TileSim</div>
        <AppearanceToggle />
      </div>
      <form class="auth-form" @submit.prevent="submit">
        <header>
          <button
            v-if="mode === 'reset'"
            type="button"
            class="text-action back"
            :disabled="busy"
            @click="switchMode('login')"
          >
            <ArrowLeft :size="15" />返回登录
          </button>
          <h1 id="account-heading">{{ title[mode] }}</h1>
          <p v-if="mode === 'login'">登录 TileSim，继续你的仿真实验。</p>
          <p v-else-if="mode === 'register'">创建个人工作区，保存仿真配置、运行记录和报告。</p>
          <p v-else>通过研究所内部渠道向运维提供用户名和下方申请编号，核实身份后即可设置新密码。</p>
        </header>
        <div v-if="mode === 'reset' && requestId" class="recovery">
          <label for="reset-id">申请编号</label>
          <textarea
            id="reset-id"
            readonly
            rows="2"
            :value="requestId"
            @focus="($event.target as HTMLTextAreaElement).select()"
          />
          <p>请保持本页打开，在批准后 15 分钟内完成重置。批准时旧密码、现有登录和管理权限会失效。</p>
        </div>
        <div class="entry">
          <label for="account-name">用户名</label>
          <div class="input-box">
            <UserRound :size="18" aria-hidden="true" />
            <input
              id="account-name"
              ref="usernameInput"
              v-model="username"
              name="username"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              minlength="1"
              maxlength="40"
              :disabled="busy"
              required
              autofocus
              :placeholder="mode === 'register' ? '文字、数字、点、下划线或连字符' : '输入用户名'"
            />
          </div>
        </div>
        <div class="entry">
          <label for="account-password">{{ mode === "reset" ? "新密码" : "密码" }}</label>
          <div class="input-box">
            <LockKeyhole :size="18" aria-hidden="true" />
            <input
              id="account-password"
              v-model="password"
              name="password"
              :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
              :placeholder="mode === 'login' ? '输入密码' : '至少 8 个字符'"
              :type="reveal ? 'text' : 'password'"
              :disabled="busy"
              minlength="8"
              maxlength="128"
              required
            />
            <button
              class="reveal"
              type="button"
              :aria-label="reveal ? '隐藏密码' : '显示密码'"
              :disabled="busy"
              @click="reveal = !reveal"
            >
              <component :is="reveal ? EyeOff : Eye" :size="18" />
            </button>
          </div>
        </div>
        <div v-if="mode === 'reset'" class="entry">
          <label for="confirm-password">再次输入新密码</label>
          <div class="input-box">
            <LockKeyhole :size="18" aria-hidden="true" />
            <input
              id="confirm-password"
              v-model="repeatPassword"
              autocomplete="new-password"
              placeholder="再次输入新密码"
              type="password"
              :disabled="busy"
              minlength="8"
              maxlength="128"
              required
            />
          </div>
        </div>
        <div class="options">
          <label class="remember"
            ><input v-model="remember" type="checkbox" :disabled="busy" />在此设备上保持登录 7 天</label
          >
          <button v-if="mode === 'login'" type="button" class="text-action" :disabled="busy" @click="startReset">
            忘记密码？
          </button>
        </div>
        <p v-if="error" role="alert" class="auth-error">{{ error }}</p>
        <button
          type="submit"
          class="auth-submit"
          :disabled="busy || (mode === 'reset' && !requestId)"
          :aria-busy="busy"
        >
          <LoaderCircle v-if="busy" :size="18" class="spinner" />{{ busy ? "请稍候…" : submitText[mode]
          }}<ArrowRight v-if="!busy" :size="18" aria-hidden="true" />
        </button>
        <p v-if="mode !== 'reset'" class="switch">
          {{ mode === "login" ? "还没有账号？" : "已有账号？" }}
          <button
            class="text-action"
            type="button"
            :disabled="busy"
            @click="switchMode(mode === 'login' ? 'register' : 'login')"
          >
            {{ mode === "login" ? "立即注册" : "直接登录" }}
          </button>
        </p>
        <aside v-if="httpTrial" class="trial-warning">
          <ShieldAlert :size="17" aria-hidden="true" />
          <p>内网 HTTP 连接未加密，密码、会话和仿真结果可能被读取或篡改。请使用独立临时密码，勿提交敏感数据。</p>
        </aside>
      </form>
    </section>
  </main>
</template>

<style scoped>
.auth-page {
  display: grid;
  grid-template-columns: minmax(0, 1.14fr) minmax(470px, 1fr);
  min-height: 100vh;
  min-height: 100dvh;
  padding: 16px;
  background: var(--panel);
}
.auth-visual {
  --art-inset: clamp(26px, 3.4vw, 66px);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  container-type: size;
  padding: var(--art-inset);
  background:
    radial-gradient(ellipse at 58% 48%, #2e50ae 0%, transparent 53%),
    radial-gradient(ellipse at 100% 83%, #453ca759, transparent 53%),
    linear-gradient(145deg, #0b1636, #152860 53%, #111b46);
  color: white;
  border-radius: 24px;
}
.auth-visual::before {
  position: absolute;
  content: "";
  inset: 0;
  z-index: -1;
  background-image: radial-gradient(#a2c5ff50 0.8px, transparent 1px);
  background-size: 22px 22px;
  mask-image: linear-gradient(transparent 4%, black 36%, black 66%, transparent 90%);
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 29px;
  font-weight: 720;
  letter-spacing: -0.055em;
  line-height: 1;
}
.auth-visual .brand img {
  filter: brightness(1.43) saturate(0.82);
}
.visual-copy {
  position: relative;
  margin-right: 44px;
  pointer-events: none;
}
.visual-copy h2 {
  margin: 0 0 10px;
  color: inherit;
  font-size: clamp(25px, 2.6vw, 46px);
  letter-spacing: -0.045em;
  line-height: 1.25;
}
.auth-page p {
  margin: 0;
}
.visual-copy p {
  color: #cad9ff;
  font-size: clamp(14px, 1.08vw, 18px);
  line-height: 1.8;
}
.auth-content {
  display: grid;
  grid-template-rows: 60px 1fr 60px;
  padding: 0 clamp(22px, 4vw, 90px);
  min-width: 0;
}
.auth-toolbar {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 12px;
}
.auth-toolbar .brand {
  display: none;
}
.auth-form {
  width: min(100%, 402px);
  align-self: center;
  justify-self: center;
  display: grid;
  gap: 20px;
  color: var(--ink);
  animation: arrive 380ms var(--ease-emphasized) both;
}
@keyframes arrive {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}
.auth-form h1 {
  margin: 0 0 9px;
  line-height: 1.25;
  letter-spacing: -0.045em;
  font-size: clamp(32px, 2.55vw, 42px);
}
.auth-form header {
  margin-bottom: 9px;
}
.auth-form header p {
  font-size: 15px;
  color: var(--muted);
  line-height: 1.75;
}
.auth-form button {
  cursor: pointer;
  border: 0;
}
.auth-form button:disabled {
  opacity: 0.62;
  cursor: wait;
}
.entry,
.recovery {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.entry label,
.recovery label {
  font-weight: 600;
  color: var(--ink-soft);
}
.input-box {
  display: flex;
  align-items: center;
  height: 50px;
  border: 1px solid color-mix(in srgb, var(--line-strong) 45%, var(--line));
  border-radius: 11px;
  background: var(--control-bg);
  color: var(--muted);
  padding-left: 15px;
  transition:
    box-shadow 0.18s,
    border-color 0.18s;
}
.input-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 13%, transparent);
  color: var(--accent);
}
.input-box input {
  flex: 1;
  width: 0;
  min-width: 0;
  align-self: stretch;
  background: transparent;
  color: var(--ink);
  padding: 0 12px;
  font-size: 15px;
  border: 0;
  outline: 0;
}
.input-box input::placeholder {
  color: var(--muted);
  font-size: 14px;
}
.reveal {
  display: grid;
  place-items: center;
  align-self: stretch;
  width: 46px;
  border-radius: 9px;
  background: transparent;
  color: var(--muted);
}
.reveal:hover,
.text-action:hover {
  color: var(--accent-hover);
}
.options,
.remember,
.auth-submit,
.text-action,
.switch {
  display: flex;
  align-items: center;
}
.options {
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  color: var(--ink-soft);
  font-size: 13px;
}
.remember {
  gap: 8px;
  cursor: pointer;
  min-height: 26px;
}
.remember input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: #4255d9;
  cursor: pointer;
}
.text-action {
  padding: 2px 0;
  background: transparent;
  color: var(--accent);
  font-weight: 600;
  gap: 6px;
}
.text-action:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.back {
  margin-bottom: 20px;
}
.auth-submit {
  justify-content: center;
  width: 100%;
  min-height: 50px;
  gap: 10px;
  border-radius: 11px;
  background: linear-gradient(110deg, #425be0, #4d46cd);
  box-shadow:
    0 6px 16px -7px #364dcc88,
    inset 0 1px #ffffff2b;
  color: white;
  font-size: 16px;
  font-weight: 650;
  transition:
    filter 0.18s,
    transform 0.18s;
}
.auth-submit:hover:enabled {
  filter: brightness(1.07);
  transform: translateY(-1px);
}
.auth-submit:active:enabled {
  transform: translateY(0);
}
.spinner {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(1turn);
  }
}
.switch {
  justify-content: center;
  color: var(--muted);
  gap: 3px;
}
.trial-warning,
.auth-error,
.recovery {
  padding: 12px 14px;
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.7;
}
.trial-warning {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-top: 6px;
  background: var(--warning-soft);
  color: var(--warning-ink);
}
.trial-warning svg {
  flex: none;
  margin-top: 2px;
}
.auth-error {
  color: var(--danger-ink);
  background: var(--danger-soft);
  font-size: 13px;
}
.recovery {
  background: var(--surface-muted);
  color: var(--muted);
}
.recovery textarea {
  display: block;
  width: 100%;
  padding: 7px;
  color: var(--ink);
  background: var(--control-bg);
  border-radius: 7px;
  border: 1px solid var(--line);
  resize: none;
  font: 13px/1.5 var(--font-mono);
  overflow-wrap: anywhere;
  user-select: all;
}
@media (max-height: 780px) {
  .auth-content {
    grid-template-rows: 46px 1fr 30px;
  }
  .auth-form {
    gap: 15px;
  }
  .auth-form header {
    margin-bottom: 4px;
  }
}
@media (max-width: 870px) {
  .auth-page {
    display: block;
    padding: 0;
  }
  .auth-visual {
    display: none;
  }
  .auth-content {
    min-height: 100vh;
    min-height: 100dvh;
    padding: 8px clamp(20px, 6vw, 60px) 24px;
    grid-template-rows: 64px 1fr 42px;
    gap: 24px;
  }
  .auth-toolbar {
    justify-content: space-between;
  }
  .auth-toolbar .brand {
    display: flex;
    font-size: 23px;
    gap: 7px;
  }
  .input-box input {
    font-size: 16px;
  }
}
@media (max-width: 480px) {
  .auth-content {
    grid-template-rows: 56px 1fr 0;
    gap: 16px;
  }
  .auth-form {
    gap: 17px;
  }
  .auth-form h1 {
    font-size: 31px;
  }
  .recovery textarea {
    font-size: 12px;
    min-height: 70px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .auth-form,
  .spinner {
    animation: none;
  }
  .auth-submit:hover:enabled {
    transform: none;
  }
}
</style>
