/** @vitest-environment jsdom */

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import OverviewConfidence from "../../src/components/OverviewConfidence.vue";
import { setLocale } from "../../src/i18n";
import { useDashboard } from "../../src/store/dashboard";
import fixtures from "../fixtures/report-bundles.json";

const { state } = useDashboard();
function reports(id) {
  return structuredClone(fixtures.cases.find((item) => item.id === id).reports);
}
function render() {
  return mount(OverviewConfidence, {
    global: {
      stubs: {
        ArtifactEvidenceLink: { props: ["sourcePath"], template: '<a :data-source="sourcePath" />' },
      },
    },
  });
}

enableAutoUnmount(afterEach);
const initialBundle = state.bundle;
beforeEach(() => {
  setLocale("en-US");
  state.bundle = {
    ...initialBundle,
    validation: reports("synthetic-s1-s6-complete").validation,
    metrics: reports("held-out-s1-s6").metrics,
  };
});
afterEach(() => {
  state.bundle = initialBundle;
  setLocale("zh-CN");
});

describe("validation report review", () => {
  it("leads with the validation report's claim, even when the metrics report has held-out provenance", async () => {
    const wrapper = render();
    const summary = wrapper.get("summary");
    expect(summary.get(".confidence-claim").text()).toBe("Exploratory claims");
    expect(summary.text()).toContain("Uncalibrated");
    expect(summary.text()).not.toContain("Held-out validation");
    expect(summary.get(".confidence-gaps b").text()).toBe("1");
    expect(summary.text()).not.toMatch(/blocker|95%/i);
    expect(wrapper.find(".confidence-details").exists()).toBe(false);
    await summary.trigger("click");
    await wrapper.get("details").trigger("toggle");
    expect(wrapper.text()).toContain("Synthetic consistency only.");
    expect(wrapper.text()).not.toMatch(/Technical field:|calibration_level =/);
    expect(wrapper.find('[data-source="validation:/trace_provenance/calibration_level"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("Synthetic consistency check");
    expect(wrapper.text()).toContain("Production use requires separate validation.");

    delete state.bundle.validation.trace_provenance;
    await nextTick();
    expect(summary.get(".confidence-claim").text()).toBe("Synthetic consistency only.");
    delete state.bundle.validation.claim_scope_summary;
    await nextTick();
    expect(summary.get(".confidence-claim").text()).toBe("Not provided by report");
    state.bundle.validation = reports("held-out-s1-s6").validation;
    await nextTick();
    expect(summary.get(".confidence-claim").text()).toBe("Held-out validation");
  });

  it("keeps missing gap counts distinct from zero and hides absent reports", async () => {
    state.bundle.validation.checks[0].status = "fail";
    delete state.bundle.validation.open_gaps;
    const wrapper = render();
    expect(wrapper.get(".confidence-gaps b").text()).toBe("Not reported");
    state.bundle.validation.open_gaps = [];
    await nextTick();
    expect(wrapper.get(".confidence-gaps b").text()).toBe("0");
    state.bundle.validation = null;
    await nextTick();
    expect(wrapper.find("details").exists()).toBe(false);
  });

  it("keeps gap pointers, requested and actual fidelity, checks, and coverage inside the closed details layer", async () => {
    const wrapper = render();
    const details = wrapper.get('[data-help-anchor="overview-confidence"]');
    expect(details.element.open).toBe(false);
    await details.get("summary").trigger("click");
    expect(details.element.open).toBe(true);
    await details.trigger("toggle");
    expect(details.get(".gap-panel a").attributes("data-source")).toBe("validation:/open_gaps/0");
    const fidelity = details.get(".validation-disclosure");
    await fidelity.get("summary").trigger("click");
    const analytical = fidelity.findAll(".fidelity-row")[2];
    expect(
      analytical.findAll(".fidelity-value").map((item) => [item.get("small").text(), item.get("b").text()]),
    ).toEqual([
      ["Requested simulation fidelity", "Discrete-event simulation (DES)"],
      ["Actual simulation fidelity", "Analytical estimation"],
    ]);
    expect(analytical.text()).not.toMatch(/requested_fidelity|actual_fidelity|Backend original:/);
    expect(analytical.get("a").attributes("data-source")).toBe("validation:/resolution_entries/2");
    const checks = details
      .findAll(".validation-disclosure")
      .find((item) => item.text().includes("Individual validation records"));
    await checks.get("summary").trigger("click");
    expect(checks.get(".check-row a").attributes("data-source")).toBe("validation:/checks/0");
    const coverage = details.get(".coverage-panel");
    const checkCoverage = coverage.get('[data-coverage-group="validation-checks-refs"] .coverage-diagnostics');
    await checkCoverage.get("summary").trigger("click");
    expect(checkCoverage.text()).toContain("evidence_refs");
  });
});
