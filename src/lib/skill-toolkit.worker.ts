/// <reference lib="webworker" />
import { configureToolkit } from "./configure-toolkit";

const worker = self as DedicatedWorkerGlobalScope;
worker.onmessage = ({ data }) => {
  const { bytes, edition, origin, registration } = data;
  const configured = configureToolkit(new Uint8Array(bytes), edition, origin, true, registration);
  worker.postMessage(configured.buffer, [configured.buffer]);
};
