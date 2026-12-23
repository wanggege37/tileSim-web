<script setup lang="ts">
import { computed, h } from "vue";
const props = defineProps<{ text: string }>();
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));
const blocks = computed(() => {
  const lines = props.text.split(/\r?\n/);
  const parts: { kind: string; value: string; head?: string[]; rows?: string[][] }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith("```")) {
      const body = [];
      while (++i < lines.length && !lines[i].trim().startsWith("```")) body.push(lines[i]);
      parts.push({ kind: "code", value: body.join("\n") });
      continue;
    }
    if (line.includes("|") && lines[i + 1]?.includes("|")) {
      const head = cells(line),
        rule = cells(lines[i + 1]);
      if (head.length > 1 && head.length === rule.length && rule.every((cell) => /^:?-+:?$/.test(cell))) {
        i++;
        const rows = [];
        while (lines[i + 1]?.includes("|") && cells(lines[i + 1]).length === head.length) rows.push(cells(lines[++i]));
        parts.push({ kind: "table", head, rows, value: "" });
        continue;
      }
    }
    const heading = /^#{1,6}\s+/.test(line),
      bullet = /^[-*+]\s+/.test(line);
    parts.push({
      kind: heading ? "heading" : bullet ? "bullet" : "body",
      value: line.replace(/^(?:#{1,6}|[-*+])\s+/, ""),
    });
  }
  return parts;
});
const Inline = (props: { text: string }) =>
  h(
    "span",
    props.text
      .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
      .map((s, i) => (i % 2 === 0 ? s : s.startsWith("*") ? h("strong", s.slice(2, -2)) : h("code", s.slice(1, -1)))),
  );
</script>
<template>
  <div class="rich">
    <template v-for="(block, i) in blocks" :key="i">
      <div v-if="block.kind === 'table'" class="scroll-table" tabindex="0">
        <table>
          <thead>
            <tr>
              <th v-for="(cell, j) in block.head" :key="j" scope="col"><Inline :text="cell" /></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, j) in block.rows" :key="j">
              <td v-for="(cell, k) in row" :key="k"><Inline :text="cell" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <pre v-else-if="block.kind === 'code'">{{ block.value }}</pre>
      <h4 v-else-if="block.kind === 'heading'"><Inline :text="block.value" /></h4>
      <p v-else :class="block.kind"><Inline :text="block.value" /></p>
    </template>
  </div>
</template>
<style scoped>
.rich {
  min-width: 0;
  white-space: normal;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 7px;
  line-height: 1.72;
}
p,
h4,
pre {
  margin: 0;
}
h4 {
  font-size: 15px;
  letter-spacing: 0.005em;
}
h4:not(:first-child) {
  margin-top: 6px;
}
.bullet {
  padding-left: 16px;
  position: relative;
}
.bullet:before {
  content: "";
  position: absolute;
  left: 2px;
  top: 0.68em;
  width: 5px;
  height: 5px;
  background: var(--violet);
  border-radius: 50%;
}
pre,
:deep(code) {
  font:
    12px/1.7 ui-monospace,
    monospace;
  background: var(--surface-muted);
  border-radius: 5px;
  padding: 2px 5px;
}
pre {
  overflow: auto;
  padding: 12px;
  white-space: pre;
}
.scroll-table {
  overflow: auto;
  max-height: 390px;
  border: 1px solid var(--line);
  border-radius: 11px;
  margin-block: 4px;
}
table {
  width: 100%;
  border-spacing: 0;
  font-size: 12px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
}
th,
td {
  padding: 9px 11px;
  text-align: left;
  white-space: normal;
  min-width: 5em;
  overflow-wrap: anywhere;
}
th {
  position: sticky;
  top: 0;
  background: var(--surface-muted);
  color: var(--muted);
  font-weight: 600;
}
td {
  border-top: 1px solid var(--line);
}
tr:hover td {
  background: var(--tint);
}
</style>
