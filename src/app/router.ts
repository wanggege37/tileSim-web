import {
  communicationSection,
  isCommunicationHash,
  isRequestEvidenceHash,
  requestEvidenceSection,
} from "../entities/navigation/model";
import { createRouter, createWebHistory, type RouteLocationNormalized, type RouteLocationRaw } from "vue-router";

export const routeViewIds = [
  "overview",
  "execution",
  "replay",
  "metrics",
  "validation",
  "raw_evidence",
  "evidence_agent",
  "evidence_lab",
  "design_space",
  "history",
  "experiment",
  "skill_guide",
] as const;

export type RouteViewId = (typeof routeViewIds)[number];

const routeViewSet = new Set<string>(routeViewIds);

export function isRouteViewId(value: unknown): value is RouteViewId {
  return typeof value === "string" && routeViewSet.has(value);
}

function firstQueryString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

export function restoredLegacyRoute(to: Pick<RouteLocationNormalized, "query" | "hash">): RouteLocationRaw | true {
  const legacyView = firstQueryString(to.query.view);
  const section =
    legacyView === "fabric" ? communicationSection : legacyView === "attribution" ? requestEvidenceSection : null;
  if (section) {
    const query = { ...to.query };
    delete query.view;
    return { ...section, query, hash: to.hash || section.hash };
  }
  if (!isRouteViewId(legacyView)) return true;

  const query: Record<string, string> = {};
  const runId = firstQueryString(to.query.run);
  if (runId && /^run-[\w-]+$/.test(runId)) query.run = runId;

  for (const key of ["artifact_sha256", "schema_set_revision", "from"] as const) {
    const value = firstQueryString(to.query[key]);
    if (value) query[key] = value;
  }

  return {
    name: legacyView,
    query: Object.keys(query).length > 0 ? query : undefined,
  };
}

export const router = createRouter({
  history: createWebHistory(),
  // Inline evidence controls focus and scroll when its section mounts (including lazy route loads).
  scrollBehavior: (to) =>
    (to.name === "metrics" && isCommunicationHash(to.hash)) ||
    (to.name === "execution" && isRequestEvidenceHash(to.hash))
      ? false
      : { top: 0 },
  routes: [
    {
      path: "/",
      name: "root",
      redirect: (to) => {
        const restored = restoredLegacyRoute(to);
        return restored === true ? { name: "overview" } : restored;
      },
    },
    {
      path: "/overview",
      name: "overview",
      component: () => import("../views/OverviewView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/execution",
      name: "execution",
      component: () => import("../views/ExecutionView.vue"),
      meta: { workspace: "professional" },
      beforeEnter: (to) =>
        Object.keys(to.query).some((key) => key.startsWith("evidence_") && key !== "evidence_request")
          ? { name: "raw_evidence", query: to.query, hash: to.hash, replace: true }
          : true,
    },
    {
      path: "/replay",
      name: "replay",
      component: () => import("../views/ReplayView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/raw-evidence",
      name: "raw_evidence",
      component: () => import("../views/RawEvidenceView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/metrics",
      name: "metrics",
      component: () => import("../views/MetricsView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/fabric",
      redirect: (to) => ({ ...communicationSection, query: to.query, hash: to.hash || communicationSection.hash }),
    },
    {
      path: "/attribution",
      redirect: (to) => ({ ...requestEvidenceSection, query: to.query, hash: to.hash || requestEvidenceSection.hash }),
    },
    {
      path: "/validation",
      name: "validation",
      component: () => import("../views/ValidationView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/evidence-agent",
      name: "evidence_agent",
      component: () => import("../views/EvidenceAgentView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/evidence-lab",
      name: "evidence_lab",
      component: () => import("../views/Week7EvidenceView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/design-space",
      name: "design_space",
      component: () => import("../views/DesignSpaceView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/history",
      name: "history",
      props: (route) => ({ allRuns: route.query.scope === "all" }),
      component: () => import("../views/HistoryView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/experiment",
      name: "experiment",
      props: (route) => ({ copyRun: typeof route.query.copyRun === "string" ? route.query.copyRun : "" }),
      component: () => import("../views/ExperimentView.vue"),
      meta: { workspace: "professional" },
    },
    {
      path: "/skill",
      name: "skill_guide",
      component: () => import("../views/SkillGuideView.vue"),
      meta: { workspace: "professional" },
    },
    { path: "/:pathMatch(.*)*", redirect: "/overview" },
  ],
});

export function routeForView(
  view: string,
  runId: string | null,
  evidenceRequestId: string | null = null,
): RouteLocationRaw {
  if (!isRouteViewId(view)) return { name: "overview" };
  if (view === "evidence_lab") return { name: view };
  return {
    name: view,
    query: runId ? { run: runId, ...(evidenceRequestId ? { evidence_request: evidenceRequestId } : {}) } : undefined,
  };
}
