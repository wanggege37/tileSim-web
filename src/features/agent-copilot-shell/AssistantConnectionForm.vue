<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ArrowRight, Check, Eye, EyeOff, LoaderCircle, Unplug, ShieldCheck, RefreshCw } from "@lucide/vue";
import {
  browserAssistant,
  streamAssistant,
  type AssistantConnection,
  type ProviderModel,
  type ProviderProtocol,
} from "../../lib/api/assistant";

const props = defineProps<{
  connection: AssistantConnection | null;
  available: boolean;
  remembered: boolean;
  task?: string;
}>();
const emit = defineEmits<{
  connect: [connection: AssistantConnection, remember: boolean];
  disconnect: [];
  cancel: [];
}>();
const protocol = ref<ProviderProtocol | "">(props.connection?.protocol || "");
const baseUrl = ref(props.connection?.base_url || "");
const model = ref(props.connection?.model || "");
const insecurePage = browserAssistant && location.protocol === "http:";
const protocolHint = computed(() => {
  if (protocol.value === "openai") return "https://api.openai.com/v1";
  if (protocol.value === "anthropic") return "https://api.anthropic.com";
  return "输入供应商地址";
});
const key = ref("");
const remember = ref(props.remembered);
const reveal = ref(false);
const error = ref("");
const pending = ref(false);
const latency = ref<number | null>(null);
const models = ref<ProviderModel[]>([]);
const listing = ref(false);
const directoryError = ref("");
const directoryTime = ref(0);
const partial = ref(false);
const manual = ref(false);
let lookup: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const address = ref<HTMLInputElement>();
const canReuse = computed(() =>
  Boolean(
    props.connection &&
    props.connection.protocol === protocol.value &&
    props.connection.base_url === baseUrl.value.trim(),
  ),
);
const addressError = computed(() => {
  if (!baseUrl.value.trim()) return "";
  try {
    const url = new URL(baseUrl.value.trim());
    const local = !browserAssistant && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return "请使用 HTTPS 供应商地址。";
    if (url.username || url.password || url.search || url.hash || url.origin === location.origin)
      return "请填写独立的供应商地址，移除凭据和查询参数。";
    if (
      /\/responses\/?$/.test(url.pathname) ||
      (protocol.value === "openai" && /\/messages\/?$/.test(url.pathname)) ||
      (protocol.value === "anthropic" && /\/chat\/completions\/?$/.test(url.pathname))
    )
      return "地址与所选协议不匹配。";
  } catch {
    return "请填写完整的供应商地址。";
  }
  return "";
});
const ready = computed(() =>
  Boolean(
    props.available &&
    protocol.value &&
    baseUrl.value.trim() &&
    !addressError.value &&
    (canReuse.value || key.value.trim()),
  ),
);
const valid = computed(() => ready.value && Boolean(model.value.trim()));
let controller: AbortController | undefined;
watch([protocol, baseUrl, model, key], () => {
  latency.value = null;
  error.value = "";
});
function stopLookup() {
  clearTimeout(timer);
  lookup?.abort();
  listing.value = false;
}
watch([protocol, baseUrl, key], () => {
  stopLookup();
  models.value = [];
  directoryError.value = "";
  manual.value = false;
  if (ready.value) scheduleLookup();
});
watch(
  [protocol, baseUrl],
  ([nextProtocol, nextUrl], [oldProtocol, oldUrl]) => {
    if ((oldProtocol && oldProtocol !== nextProtocol) || (oldUrl && oldUrl.trim() !== nextUrl.trim())) {
      key.value = "";
      reveal.value = false;
      model.value = "";
    }
  },
  { flush: "sync" },
);
function scheduleLookup() {
  clearTimeout(timer);
  if (ready.value && !listing.value && !models.value.length) timer = setTimeout(loadModels, 800);
}
async function loadModels() {
  if (!ready.value || pending.value || listing.value || !address.value?.checkValidity()) return;
  stopLookup();
  const request = new AbortController();
  lookup = request;
  listing.value = true;
  directoryError.value = "";
  const { api_key, base_url, protocol } = settings();
  try {
    await streamAssistant({ mode: "models", api_key, base_url, protocol }, request.signal, (event) => {
      if (request.signal.aborted || event.type !== "models") return;
      models.value = event.models;
      directoryTime.value = event.elapsed_ms;
      partial.value = event.partial;
      if (!event.models.some((item) => item.id === model.value)) {
        if (manual.value || (canReuse.value && !key.value.trim())) manual.value = true;
        else model.value = event.models[0]?.id || "";
      }
    });
  } catch (reason) {
    if (!request.signal.aborted) {
      models.value = [];
      directoryError.value = reason instanceof Error ? reason.message : "目录请求失败，可手动输入模型 ID。";
    }
  } finally {
    if (lookup === request) listing.value = false;
  }
}
function choose(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  manual.value = !value;
  if (value) model.value = value;
}
function settings(): AssistantConnection {
  if (!protocol.value) throw new Error("请先选择接口协议。");
  return {
    protocol: protocol.value,
    model: model.value.trim(),
    base_url: baseUrl.value.trim(),
    api_key: key.value.trim() || (canReuse.value ? props.connection?.api_key || "" : ""),
  };
}
async function test() {
  if (!valid.value || pending.value) return;
  stopLookup();
  pending.value = true;
  error.value = "";
  latency.value = null;
  controller = new AbortController();
  try {
    await streamAssistant({ ...settings(), mode: "test" }, controller.signal, (event) => {
      if (event.type === "health") latency.value = event.elapsed_ms;
    });
  } catch (reason) {
    if (!controller.signal.aborted) error.value = reason instanceof Error ? reason.message : "连接失败，请重试。";
  } finally {
    pending.value = false;
  }
}
function save() {
  if (valid.value && !pending.value && props.available) emit("connect", settings(), remember.value);
}
watch(
  () => props.available,
  (available) => {
    if (available) scheduleLookup();
    else stopLookup();
  },
);
if (ready.value) scheduleLookup();
onBeforeUnmount(() => {
  stopLookup();
  controller?.abort();
});
defineExpose({ focus: () => address.value?.focus() });
</script>

<template>
  <form class="connection" autocomplete="off" @submit.prevent="save">
    <div>
      <h2>模型连接</h2>
      <p v-if="task">连接后将向所选模型发送「{{ task }}」任务。请选择支持工具调用的模型。</p>
      <p v-else>连接支持工具调用的模型，解读指标、设计实验或自由提问。</p>
    </div>
    <fieldset :disabled="pending || !available">
      <div class="protocol" role="group" aria-label="接口协议">
        <button type="button" :aria-pressed="protocol === 'openai'" @click="protocol = 'openai'">
          OpenAI<span>Chat Completions</span>
        </button>
        <button type="button" :aria-pressed="protocol === 'anthropic'" @click="protocol = 'anthropic'">
          Anthropic<span>Messages</span>
        </button>
      </div>
      <label
        >Base URL
        <input
          ref="address"
          v-model="baseUrl"
          type="url"
          spellcheck="false"
          required
          maxlength="1024"
          :placeholder="protocolHint"
          aria-label="Base URL"
        />
        <small v-if="addressError" role="alert">{{ addressError }}</small>
        <small v-else-if="browserAssistant">浏览器直连供应商，需支持 HTTPS 和跨域访问。</small>
        <small v-else-if="protocol === 'openai'">可填域名、带版本的网关地址或完整的 Chat Completions 地址。</small>
        <small v-else-if="!protocol">先选择供应商支持的接口协议。</small>
      </label>
      <label
        >API Key
        <span class="secret">
          <input
            v-model="key"
            :type="reveal ? 'text' : 'password'"
            autocomplete="new-password"
            spellcheck="false"
            :required="!canReuse"
            maxlength="4096"
            :placeholder="canReuse ? '沿用当前密钥' : '输入 API Key'"
            aria-label="API Key"
          />
          <button type="button" :aria-label="reveal ? '隐藏密钥' : '显示密钥'" @click="reveal = !reveal">
            <component :is="reveal ? EyeOff : Eye" :size="16" />
          </button>
        </span>
      </label>
      <div class="model-field">
        <div class="model-label">
          <label :for="models.length ? 'provider-model' : 'manual-model'">模型</label>
          <button type="button" class="link" :disabled="listing || !ready" @click="loadModels">
            <RefreshCw :size="13" :class="{ spin: listing }" />{{
              listing ? "获取中…" : models.length ? "刷新模型" : "获取模型"
            }}
          </button>
        </div>
        <select v-if="models.length" id="provider-model" :value="manual ? '' : model" @change="choose">
          <option v-for="item in models" :key="item.id" :value="item.id">
            {{ item.name === item.id ? item.id : item.name + " · " + item.id }}
          </option>
          <option value="">手动输入模型 ID</option>
        </select>
        <input
          v-if="!models.length || manual"
          id="manual-model"
          v-model="model"
          aria-label="模型 ID"
          required
          maxlength="128"
          spellcheck="false"
          placeholder="模型 ID"
          @input="manual = true"
        />
        <small v-if="directoryError" role="status">{{ directoryError }}</small>
        <small v-else-if="models.length" class="success" role="status"
          ><span class="dot"></span>目录可访问 · {{ partial ? "前 " : "" }}{{ models.length }} 个模型 ·
          {{ directoryTime }} ms</small
        >
      </div>
    </fieldset>
    <label class="remember"><input v-model="remember" type="checkbox" />在此浏览器记住模型连接</label>
    <p class="privacy">
      <ShieldCheck :size="16" />{{
        remember ? "密钥加密保存在本机。共用电脑请取消勾选。" : "仅在当前页面使用，应用后清除已保存的配置。"
      }}模型会收到对话、页面名称、运行 ID、选中记录的位置和工具查询结果。
    </p>
    <small v-if="insecurePage" class="http-hint">当前页面使用 HTTP，传输中可能被篡改。请使用限额临时密钥。</small>
    <p v-if="!available" role="alert">工作区暂不可用，请检查服务连接。</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <p v-else-if="latency !== null" class="success" role="status">
      <Check :size="15" />模型连接成功 · {{ latency }} ms
    </p>
    <small v-else>测试连接只请求所选模型一次，最多生成 1 个 token。</small>
    <div class="actions">
      <button v-if="pending" type="button" @click="controller?.abort()">
        <LoaderCircle class="spin" :size="15" />取消测试
      </button>
      <button v-else type="button" :disabled="!valid || !available" @click="test">测试连接</button>
      <button class="primary" type="submit" :disabled="pending || !valid || !available">
        {{ task ? "连接并提问" : connection ? "应用设置" : "开始对话" }} <ArrowRight :size="16" />
      </button>
    </div>
    <div class="actions">
      <button class="link" type="button" @click="emit('cancel')">{{ connection ? "返回对话" : "返回快捷提问" }}</button>
      <button v-if="connection" class="link" type="button" @click="emit('disconnect')">
        <Unplug :size="14" />断开并清空
      </button>
    </div>
  </form>
</template>

<style scoped>
.connection,
fieldset {
  display: grid;
  gap: 14px;
}
.connection {
  padding: 20px 21px;
}
fieldset {
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  border: 0;
  padding: 0;
  margin: 0;
}
h2 {
  font-size: 22px;
  margin: 0 0 8px;
  letter-spacing: -0.04em;
}
p,
small {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
}
small,
.privacy {
  font-size: 12px;
  font-weight: 400;
}
label {
  display: grid;
  gap: 7px;
  color: var(--ink);
  font-size: 13px;
  font-weight: 620;
}
input,
select {
  width: 100%;
  min-width: 0;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--ink);
  border: 1px solid var(--line-strong);
  padding: 12px;
  font-size: 13px;
  font-weight: 450;
}
.remember {
  display: flex;
  align-items: center;
  gap: 8px;
}
.remember input {
  width: 16px;
  height: 16px;
  accent-color: var(--violet);
}
input:focus,
select:focus {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.protocol {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 9px;
}
.protocol button {
  display: grid;
  justify-items: start;
  justify-content: start;
  gap: 3px;
  padding: 10px 13px;
  border: 1px solid var(--line-strong);
  border-radius: 11px;
  font-size: 14px;
  font-weight: 650;
  color: var(--ink);
  background: var(--surface);
}
.protocol span {
  font-size: 11px;
  font-weight: 450;
  color: var(--muted);
}
.protocol [aria-pressed="true"] {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, var(--surface));
  color: var(--highlight);
}
.http-hint {
  color: var(--warning-ink, var(--ink));
}
.model-field {
  display: grid;
  gap: 8px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.model-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.model-label .link {
  padding: 0;
  color: var(--highlight);
  background: transparent;
  border: 0;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #16a577;
}
.secret {
  position: relative;
}
.secret input {
  padding-right: 42px;
}
.secret button {
  position: absolute;
  inset: 0 0 0 auto;
  width: 42px;
  border: 0;
  background: transparent;
  color: var(--muted);
}
.actions,
.privacy,
.success {
  display: flex;
  gap: 9px;
  align-items: center;
  justify-content: space-between;
}
.privacy {
  align-items: flex-start;
}
.privacy svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent);
}
.success {
  justify-content: flex-start;
  color: var(--positive-ink, var(--ink));
}
[role="alert"] {
  color: var(--danger-ink);
}
.connection .actions button {
  flex: 1;
  min-height: 42px;
}
.actions .link {
  flex: none;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
}
</style>
