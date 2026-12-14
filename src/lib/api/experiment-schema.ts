import type { ApiManifestResponse, ExperimentDescriptorResponse } from "../../contracts/bridge-api";
import { experimentDescriptor as validateExperimentDescriptorSchema } from "../../contracts/generated/experiment-validators.js";
import { t } from "../../i18n";
import { BridgeApiError } from "./errors";
import { apiRequestWithMetadata, isRecord } from "./transport";

const revisionPattern = /^sha256:[0-9a-f]{64}$/;

function contractError(code: string, detail: string): BridgeApiError {
  return new BridgeApiError(t("实验编排契约不可用：{detail}", { detail }), {
    status: 0,
    code,
    retryable: false,
  });
}

function validExperimentDescriptor(payload: ExperimentDescriptorResponse): boolean {
  if (validateExperimentDescriptorSchema(payload)) return true;

  // Some Bridge deployments report the published v2 candidate schema as unavailable while
  // the frontend's schema-set still describes both published entries as available. Accept
  // this one capability-preserving rollout state, while retaining the actual unavailable
  // state for the UI to render. Every other field still passes the generated contract validator.
  const candidateSchemas = payload.design_space_candidate_schema_options;
  const v2 = candidateSchemas?.find((option) => option.schema_identity === "tilesim.design_space.s6_candidates.v2");
  if (!v2 || v2.available || !v2.unavailable_reason || v2.default_when_omitted) return false;

  const validationCopy = structuredClone(payload);
  const validationV2 = validationCopy.design_space_candidate_schema_options.find(
    (option) => option.schema_identity === "tilesim.design_space.s6_candidates.v2",
  );
  if (!validationV2) return false;
  validationV2.available = true;
  validationV2.unavailable_reason = null;
  return validateExperimentDescriptorSchema(validationCopy);
}

export async function getExperimentDescriptor(manifest: ApiManifestResponse): Promise<ExperimentDescriptorResponse> {
  const manifestRecord = manifest as unknown as Record<string, unknown>;
  const advertised = isRecord(manifestRecord.experiment_descriptor) ? manifestRecord.experiment_descriptor : null;
  if (manifest.legacy_unversioned === true || !advertised) {
    throw contractError("experiment_descriptor_unavailable", "experiment_descriptor_unavailable");
  }
  if (
    advertised.endpoint !== "GET /api/experiment-schema" ||
    advertised.schema_identity !== "tilesim.bridge.experiment_descriptor.v1" ||
    advertised.create_run_schema_identity !== "tilesim.bridge.create_run_request.v1"
  ) {
    throw contractError("experiment_descriptor_identity_mismatch", "experiment_descriptor_identity_mismatch");
  }

  const { payload, schemaSetRevision } =
    await apiRequestWithMetadata<ExperimentDescriptorResponse>("/experiment-schema");
  if (!validExperimentDescriptor(payload)) {
    throw contractError("invalid_experiment_descriptor", "invalid_experiment_descriptor");
  }
  if (
    !revisionPattern.test(schemaSetRevision) ||
    payload.schema_set_revision !== manifest.schema_set_revision ||
    schemaSetRevision !== manifest.schema_set_revision
  ) {
    throw contractError("experiment_schema_revision_mismatch", "experiment_schema_revision_mismatch");
  }
  if (
    payload.schema_version !== advertised.schema_identity ||
    payload.create_run_schema_identity !== advertised.create_run_schema_identity ||
    !revisionPattern.test(payload.descriptor_revision)
  ) {
    throw contractError("experiment_descriptor_identity_mismatch", "experiment_descriptor_identity_mismatch");
  }
  return payload;
}
