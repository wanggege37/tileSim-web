import { queryClient } from "../../lib/query-client";
import { bridgeApi } from "../../lib/api";
import { probeBridgeClient } from "../../lib/api/client";
import { getApiManifest } from "../../lib/api/manifest";
import { BridgeApiError } from "../../lib/api";
import { getAgentOrchestrationCapabilitySnapshot } from "../../lib/api/agent-orchestration-capabilities";

function backendIdentity(health: Record<string, unknown>): string {
  return [
    health.source_revision,
    health.build_revision,
    health.source_state_digest,
    health.build_state_digest,
    health.deployment_ref,
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join("|");
}

export async function fetchBridgeBootstrap({
  refresh = false,
  onConnection,
}: {
  refresh?: boolean;
  onConnection?: (connection: {
    manifest: Awaited<ReturnType<typeof bridgeApi.manifest>>;
    health: Awaited<ReturnType<typeof bridgeApi.health>>;
    catalog: Awaited<ReturnType<typeof bridgeApi.catalog>>;
    capabilities: Awaited<ReturnType<typeof bridgeApi.capabilities>>;
  }) => void;
} = {}) {
  if (refresh) await queryClient.invalidateQueries({ queryKey: ["bridge", "bootstrap"] });
  return queryClient.fetchQuery({
    queryKey: ["bridge", "bootstrap"],
    staleTime: refresh ? 0 : 15_000,
    queryFn: async () => {
      const [manifest, health, catalog, capabilities] = await Promise.all([
        bridgeApi.manifest(),
        bridgeApi.health(),
        bridgeApi.catalog(),
        bridgeApi.capabilities(),
      ]);
      onConnection?.({ manifest, health, catalog, capabilities });
      let orchestrationCapability: Awaited<ReturnType<typeof getAgentOrchestrationCapabilitySnapshot>> | null = null;
      let orchestrationCapabilityError = "";
      const manifestRecord = manifest as unknown as Record<string, unknown>;
      if (manifest.legacy_unversioned === true) {
        return {
          manifest,
          health,
          catalog,
          capabilities,
          orchestrationCapability,
          orchestrationCapabilityError,
          experimentDescriptor: null,
          experimentDescriptorStatus: "legacy_compatibility" as const,
          experimentDescriptorError: "experiment_descriptor_unavailable",
          evidenceAgentDescriptor: null,
          evidenceAgentDescriptorStatus: "legacy_compatibility" as const,
          evidenceAgentDescriptorError: "evidence_agent_unavailable",
        };
      }
      const identity = backendIdentity(health as unknown as Record<string, unknown>);
      const [experimentDescriptorResult, evidenceAgentDescriptorResult, orchestrationResult] = await Promise.all([
        manifestRecord.experiment_descriptor
          ? queryClient
              .fetchQuery({
                queryKey: ["bridge", "experiment-schema", identity, manifest.schema_set_revision],
                staleTime: refresh ? 0 : 15_000,
                queryFn: () => bridgeApi.experimentSchema(manifest),
              })
              .then((descriptor) => ({ descriptor, status: "supported" as const, error: "" }))
              .catch((error) => ({
                descriptor: null,
                status: "contract_error" as const,
                error: error instanceof BridgeApiError ? error.code : "experiment_descriptor_fetch_failed",
              }))
          : Promise.resolve({
              descriptor: null,
              status: "contract_error" as const,
              error: "experiment_descriptor_unavailable",
            }),
        import.meta.env.MODE !== "personal" && manifestRecord.evidence_agent
          ? queryClient
              .fetchQuery({
                queryKey: ["bridge", "evidence-agent-capabilities", identity, manifest.schema_set_revision],
                staleTime: refresh ? 0 : 15_000,
                queryFn: () => bridgeApi.evidenceAgentCapabilities(manifest),
              })
              .then((descriptor) => ({ descriptor, status: "supported" as const, error: "" }))
              .catch((error) => ({
                descriptor: null,
                status: "contract_error" as const,
                error: error instanceof BridgeApiError ? error.code : "evidence_agent_descriptor_fetch_failed",
              }))
          : Promise.resolve({
              descriptor: null,
              status: "contract_error" as const,
              error: "evidence_agent_unavailable",
            }),
        import.meta.env.MODE !== "personal" && manifestRecord.agent_orchestration_capability
          ? getAgentOrchestrationCapabilitySnapshot(manifest)
              .then((capability) => ({ capability, error: "" }))
              .catch((error) => ({
                capability: null,
                error: error instanceof BridgeApiError ? error.code : "agent_orchestration_capability_fetch_failed",
              }))
          : Promise.resolve({ capability: null, error: "agent_orchestration_capability_unadvertised" }),
      ]);
      orchestrationCapability = orchestrationResult.capability;
      orchestrationCapabilityError = orchestrationResult.error;
      return {
        manifest,
        health,
        catalog,
        capabilities,
        orchestrationCapability,
        orchestrationCapabilityError,
        experimentDescriptor: experimentDescriptorResult.descriptor,
        experimentDescriptorStatus: experimentDescriptorResult.status,
        experimentDescriptorError: experimentDescriptorResult.error,
        evidenceAgentDescriptor: evidenceAgentDescriptorResult.descriptor,
        evidenceAgentDescriptorStatus: evidenceAgentDescriptorResult.status,
        evidenceAgentDescriptorError: evidenceAgentDescriptorResult.error,
      };
    },
  });
}

export async function readBridgeVersion() {
  const [health, manifest, capabilities] = await Promise.all([
    probeBridgeClient.health(),
    getApiManifest(probeBridgeClient),
    probeBridgeClient.capabilities(),
  ]);
  return { health, manifest, capabilities };
}
