/** @vitest-environment jsdom */

import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, onMounted, onUnmounted, type PropType } from "vue";
import ExecutionVisualizationPanel from "../../src/features/execution-inspector/components/ExecutionVisualizationPanel.vue";
import type { LayerVisualization } from "../../src/features/execution-inspector/model/types";
import { setLocale } from "../../src/i18n";
import {
  buildDesignSpaceVisualization,
  buildDeviceActivityVisualization,
} from "../../src/features/execution-inspector/model/analysis-visualizations";
import { chartOption } from "../../src/features/execution-inspector/charts/chart-options";
import type { DesignCandidate } from "../../src/contracts/report-model";

enableAutoUnmount(afterEach);
// The async chart wrapper can still be importing ECharts after its panel unmounts.
// Keep the DOM available until that import finishes.
afterAll(async () => {
  await vi.dynamicImportSettled();
});
afterEach(() => setLocale("zh-CN"));

describe("execution visualization panel", () => {
  it.each(["bar", "scatter"] as const)(
    "preserves reported percentage points in the %s axis and evidence table",
    async (kind) => {
      const candidates = [75, 85].map((value, i): DesignCandidate => {
        const occupancy = {
          objective_id: "occupancy",
          metric_kind: "occupancy",
          unit: "%",
          direction: "maximize",
          availability: "available",
          value,
          evidence_ref: {},
        };
        return {
          candidate_id: `c${i}`,
          objectives: (kind === "bar"
            ? [occupancy]
            : [
                { ...occupancy, objective_id: "count", metric_kind: "count", unit: "requests", value: i + 1 },
                occupancy,
              ]) as DesignCandidate["objectives"],
        };
      });
      const visualization = buildDesignSpaceVisualization(
        { schema_version: "tilesim.design_space_report.v1", execution_scope: "S6_only", ranking: [], candidates },
        (i, j) => `design-space:/candidates/${i}/objectives/${j}`,
        (i) => `design-space:/candidates/${i}`,
      );
      expect(visualization.kind).toBe(kind);
      const option = chartOption(visualization);
      const axis = (kind === "bar" ? option.xAxis : option.yAxis) as {
        max?: number;
        axisLabel: { formatter: (value: number) => string };
      };
      expect(axis.max).toBeUndefined();
      expect(axis.axisLabel.formatter(75)).toBe("75%");
      const wrapper = mount(ExecutionVisualizationPanel, {
        props: { visualization },
        global: { stubs: { ExecutionChart: true, ArtifactEvidenceLink: true } },
      });
      await wrapper.get(".visualization-view-toggle").trigger("click");
      expect(wrapper.get("tbody").text()).toContain("75%");
      expect(wrapper.text()).not.toContain("[0, 1]");
    },
  );

  it("keeps device activity states distinct from a reported zero", () => {
    const visualization = buildDeviceActivityVisualization({
      report_id: "device-activity",
      summary: { request_count: 2, completed_request_count: 2, throughput_requests_per_second: 1 },
      system_summary: {
        device_metrics: [
          { device_id: "gpu-0", active_time_ratio: 0, evidence_state: "observed" },
          { device_id: "gpu-1", evidence_state: "no_device_tasks" },
        ],
      },
    });
    expect(visualization.kind).toBe("bar");
    expect(visualization.rows[0]?.values).toEqual([0]);
    expect(visualization.rows[1]?.values).toEqual([null]);
    expect(visualization.rows[0]?.status).toBe("observed");
    expect(visualization.rows[1]?.status).toBe("no_device_tasks");
    expect(visualization.rows[1]?.sourcePath).toBe("metrics:/system_summary/device_metrics/1");
  });

  it("does not initialize a chart for unavailable data", () => {
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: {
        visualization: {
          id: "empty",
          kind: "none",
          title: "没有数据",
          description: "保留字段表。",
          question: "是否有足够数据？",
          firstLook: "先看缺失原因。",
          boundary: "不补造数据。",
          rationale: "数据不足。",
          unit: "",
          sourcePaths: [],
          derivation: "identity",
          columns: ["值"],
          series: [],
          rows: [],
          emptyReason: "JSON 中没有对应字段。",
        },
      },
    });
    expect(wrapper.find(".execution-chart").exists()).toBe(false);
    expect(wrapper.find(".visualization-reading-protocol").exists()).toBe(false);
    expect(wrapper.get(".visualization-title-line .inline-help__bubble").text()).toBe("保留字段表。");
    expect(wrapper.text()).toContain("JSON 中没有对应字段");
  });

  it("shows matrix values without exposing schema paths or duplicating the matrix", () => {
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: {
        visualization: {
          id: "matrix",
          kind: "matrix",
          title: "来源",
          description: "状态字段。",
          question: "报告声明了什么来源？",
          firstLook: "先看报告值。",
          boundary: "分类值不用于数值比较。",
          rationale: "分类数据不使用数量图。",
          unit: "",
          sourcePaths: ["/validation/trace_provenance/source_mode"],
          derivation: "identity",
          columns: ["报告值"],
          series: [],
          rows: [
            {
              label: "source_mode",
              values: ["real_trace"],
              sourcePath: "/validation/trace_provenance/source_mode",
            },
            {
              label: "calibration_level",
              values: [null],
              sourcePath: "/validation/trace_provenance/calibration_level",
            },
          ],
        },
      },
    });
    expect(wrapper.find(".execution-chart").exists()).toBe(false);
    expect(wrapper.text()).toContain("输入来源模式");
    expect(wrapper.text()).toContain("真实系统采集 Trace");
    expect(wrapper.text()).not.toContain("技术字段：source_mode = real_trace");
    expect(wrapper.text()).not.toContain("/validation/trace_provenance/source_mode");
    expect(wrapper.text()).not.toContain("字段质量提醒");
    expect(wrapper.text()).not.toContain("calibration_level");
  });

  it("uses explained English labels without field assignments", () => {
    setLocale("en-US");
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: {
        visualization: {
          id: "semantic-matrix-en",
          kind: "matrix",
          title: "来源",
          description: "状态字段。",
          question: "报告声明了什么来源？",
          firstLook: "先看报告值。",
          boundary: "分类值不用于数值比较。",
          rationale: "分类数据不使用数量图。",
          unit: "",
          sourcePaths: ["validation:/trace_provenance/source_mode"],
          derivation: "identity",
          columns: ["报告值"],
          series: [],
          rows: [
            {
              label: "source_mode",
              values: ["synthetic_trace"],
              sourcePath: "validation:/trace_provenance/source_mode",
            },
          ],
        },
      },
    });
    expect(wrapper.text()).toContain("Input source mode");
    expect(wrapper.text()).toContain("Synthetic trace");
    expect(wrapper.text()).toContain("Generated, not captured from a real system");
    expect(wrapper.text()).not.toContain("Technical field: source_mode = synthetic_trace");
  });

  it("shows safe unknown-field and unknown-value fallbacks without rendering raw assignments", () => {
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: {
        visualization: {
          id: "unknown-matrix",
          kind: "matrix",
          title: "来源",
          description: "状态字段。",
          question: "报告声明了什么来源？",
          firstLook: "先看报告值。",
          boundary: "分类值不用于数值比较。",
          rationale: "分类数据不使用数量图。",
          unit: "",
          sourcePaths: ["validation:/future_field"],
          derivation: "identity",
          columns: ["报告值"],
          series: [],
          rows: [{ label: "future_field", values: ["future_value"], sourcePath: "validation:/future_field" }],
        },
      },
    });
    expect(wrapper.text()).toContain("未收录字段");
    expect(wrapper.text()).toContain("未识别值");
    expect(wrapper.text()).not.toContain("future_field = future_value");
    expect(wrapper.text()).not.toContain("validation:/future_field");
  });

  it("keeps self-explanatory calibration and fidelity states compact", () => {
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: {
        visualization: {
          id: "compact-fidelity-matrix",
          kind: "matrix",
          title: "精细度",
          description: "状态字段。",
          question: "本次使用什么精细度？",
          firstLook: "先看报告值。",
          boundary: "分类值不用于数值比较。",
          rationale: "分类数据不使用数量图。",
          unit: "",
          sourcePaths: ["validation:/resolution_entries/0"],
          derivation: "identity",
          columns: ["报告值"],
          series: [],
          rows: [
            {
              label: "calibration_level",
              values: ["uncalibrated"],
              sourcePath: "validation:/trace_provenance/calibration_level",
            },
            {
              label: "requested_fidelity",
              values: ["des"],
              sourcePath: "validation:/resolution_entries/0/requested_fidelity",
            },
            {
              label: "actual_fidelity",
              values: ["analytical"],
              sourcePath: "validation:/resolution_entries/0/actual_fidelity",
            },
          ],
        },
      },
    });
    expect(wrapper.text()).toContain("校准级别未校准");
    expect(wrapper.text()).toContain("请求的仿真精细度离散事件模拟（DES）");
    expect(wrapper.text()).toContain("实际仿真精细度分析估算（Analytical）");
    expect(wrapper.text()).not.toContain("calibration_level = uncalibrated");
    expect(wrapper.text()).not.toContain("真实测量校准证据");
    expect(wrapper.text()).not.toContain("全局时间轴上的动态事件模拟");
    expect(wrapper.text()).not.toContain("结构化成本模型估算");
  });

  it("keeps the complete table and exposes the selected row's exact evidence source", async () => {
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: {
        visualization: {
          id: "selectable",
          kind: "bar",
          title: "请求比较",
          description: "直接显示报告值。",
          question: "哪个请求更慢？",
          firstLook: "先看最长条。",
          boundary: "不重算指标。",
          rationale: "离散请求使用条形图。",
          unit: "µs",
          sourcePaths: ["metrics:/request_metrics/*/end_to_end_latency_ps"],
          derivation: "unit_conversion",
          columns: ["端到端"],
          rawColumns: ["end_to_end_latency_ps"],
          rawUnit: "ps",
          series: [{ name: "端到端" }],
          rows: [
            {
              label: "request-0",
              values: [12.5],
              rawValues: ["12500000"],
              sourcePath: "metrics:/request_metrics/0",
            },
            {
              label: "request-1",
              values: [0],
              rawValues: ["0"],
              sourcePath: "metrics:/request_metrics/1",
            },
          ],
        },
      },
      global: {
        stubs: {
          ArtifactEvidenceLink: {
            props: ["sourcePath", "label"],
            template: '<a class="evidence-link-stub" :data-source-path="sourcePath">{{ label }}</a>',
          },
        },
      },
    });
    await flushPromises();

    expect(wrapper.find(".visualization-reading-protocol").exists()).toBe(false);
    expect(wrapper.get(".visualization-title-line .inline-help__bubble").text()).toBe("直接显示报告值。");
    expect(wrapper.findAll(".visualization-table-scroll tbody tr")).toHaveLength(0);
    await wrapper.get(".visualization-view-toggle").trigger("click");
    expect(wrapper.findAll(".visualization-table-scroll tbody tr")).toHaveLength(2);
    expect(wrapper.text()).not.toContain("end_to_end_latency_ps");
    expect(wrapper.text()).not.toMatch(/查看数据与证据|字段范围|metrics:\/request_metrics|技术字段/);
    await wrapper.get(".visualization-view-toggle").trigger("click");
    wrapper.findComponent({ name: "AsyncComponentWrapper" }).vm.$emit("rowSelected", 0);
    await wrapper.vm.$nextTick();
    expect(wrapper.get(".visualization-selection").text()).toContain("request-0");
    expect(wrapper.find('.visualization-selection [data-source-path="metrics:/request_metrics/0"]').exists()).toBe(
      true,
    );
  });

  const pagedVisualization: LayerVisualization = {
    id: "paged-evidence",
    kind: "bar",
    title: "请求比较",
    description: "报告原值",
    question: "",
    firstLook: "",
    boundary: "不补造数据。",
    rationale: "",
    unit: "µs",
    sourcePaths: ["metrics:/request_metrics"],
    derivation: "identity",
    columns: ["值"],
    rawColumns: ["exact_ps"],
    rawUnit: "ps",
    series: [{ name: "值" }],
    rows: Array.from({ length: 60 }, (_, index) => ({
      label: `request-${index}`,
      values: [index === 59 ? null : index],
      rawValues: [index === 50 ? "9007199254740993" : String(index)],
      sourcePath: `metrics:/request_metrics/${index}`,
      status: index === 59 ? "reported" : undefined,
    })),
  };
  it("sizes categorical charts for the visible rows and tracks in each row", async () => {
    const visualization = { ...pagedVisualization, rows: pagedVisualization.rows.slice(0, 13) };
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: { visualization, compact: true },
      global: { stubs: { ExecutionChart: { template: '<div class="chart-probe" />' }, ArtifactEvidenceLink: true } },
    });
    const height = () => parseFloat(wrapper.get<HTMLElement>(".chart-probe").element.style.height);
    const fullPageHeight = height();
    await wrapper.get(".record-pager button:last-child").trigger("click");
    expect(height()).toBeLessThan(150);
    expect(fullPageHeight).toBeGreaterThan(300);
    await wrapper.get(".record-pager button:first-of-type").trigger("click");
    const series = [{ name: "A" }, { name: "B" }, { name: "C" }];
    await wrapper.setProps({ visualization: { ...visualization, series } });
    const groupedHeight = height();
    expect(groupedHeight).toBeGreaterThan(fullPageHeight);
    await wrapper.setProps({ visualization: { ...visualization, series, kind: "stacked-bar" } });
    expect(height()).toBeLessThan(groupedHeight);
    await wrapper.setProps({ visualization: { ...visualization, series, kind: "timeline" } });
    expect(height()).toBeGreaterThan(300);
    await wrapper.get(".record-pager button:last-child").trigger("click");
    expect(height()).toBeLessThan(150);
  });

  it("pages chart rows in report order independently of the exact-value table, using one chart", async () => {
    const visualization = pagedVisualization;
    let mounts = 0;
    let disposals = 0;
    const chartProbe = defineComponent({
      props: { visualization: { type: Object as PropType<LayerVisualization>, required: true } },
      setup() {
        onMounted(() => {
          mounts += 1;
        });
        onUnmounted(() => {
          disposals += 1;
        });
        return () => h("div", { class: "chart-probe" });
      },
    });
    const wrapper = mount(ExecutionVisualizationPanel, {
      props: { visualization, showBoundary: true },
      global: { stubs: { ExecutionChart: chartProbe, ArtifactEvidenceLink: true } },
    });
    await flushPromises();
    expect(mounts).toBe(1);
    expect(wrapper.find(".visualization-table-scroll").exists()).toBe(false);
    expect(wrapper.get(".visualization-title-line .inline-help__bubble").text()).toBe("报告原值");
    expect(wrapper.get(".visualization-boundary").text()).toContain("不补造数据");
    const chart = wrapper.getComponent(chartProbe);
    expect(chart.props("visualization").rows).toEqual(visualization.rows.slice(0, 12));
    chart.vm.$emit("rowSelected", 1);
    await wrapper.vm.$nextTick();
    expect(wrapper.get(".visualization-selection").text()).toContain("request-1");
    await wrapper.get(".record-pager button:last-child").trigger("click");
    expect(wrapper.find(".visualization-selection").exists()).toBe(false);
    expect(chart.props("visualization").rows).toEqual(visualization.rows.slice(12, 24));
    chart.vm.$emit("rowSelected", 1);
    await wrapper.vm.$nextTick();
    expect(wrapper.get(".visualization-selection").text()).toContain("request-13");
    expect(wrapper.emitted("rowSelected")?.at(-1)).toEqual(["request-13"]);
    expect(wrapper.get(".visualization-selection artifact-evidence-link-stub").attributes("sourcepath")).toBe(
      visualization.rows[13].sourcePath,
    );
    await wrapper.get(".visualization-view-toggle").trigger("click");
    expect(wrapper.findAll("tbody tr")).toHaveLength(25);
    expect(wrapper.findAll("tbody tr")[0].text()).toContain("0");
    expect(wrapper.get("thead").text()).toContain("报告状态");
    await wrapper.get(".record-pager button:last-child").trigger("click");
    expect(wrapper.findAll("tbody tr")[0].text()).toContain("request-25");
    await wrapper.get(".record-pager button:last-child").trigger("click");
    expect(wrapper.findAll("tbody tr")).toHaveLength(10);
    expect(wrapper.findAll("tbody tr")[0].text()).toContain("9007199254740993");
    expect(wrapper.findAll("tbody tr")[0].text()).not.toContain("metrics:/request_metrics/50");
    await wrapper.get(".visualization-view-toggle").trigger("click");
    expect(chart.props("visualization").rows).toEqual(visualization.rows.slice(12, 24));
    expect(wrapper.get(".visualization-selection").text()).toContain("request-13");
    await wrapper.setProps({ visualization: { ...visualization, rows: visualization.rows.slice(0, 2) } });
    expect(wrapper.find(".visualization-selection").exists()).toBe(false);
    await wrapper.get(".visualization-view-toggle").trigger("click");
    expect(wrapper.findAll("tbody tr")).toHaveLength(2);
    expect(wrapper.find(".record-pager").exists()).toBe(false);
    await wrapper.get(".visualization-view-toggle").trigger("click");
    expect(wrapper.find(".visualization-table-scroll").exists()).toBe(false);
    expect(mounts).toBe(1);
    expect(disposals).toBe(0);
    wrapper.unmount();
    expect(disposals).toBe(1);
  });
});
