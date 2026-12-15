"""Unit tests for :mod:`providers.assistant_model`.

Run from the ``bridge`` directory: ``python -m unittest test_assistant_model``.
No test here opens a socket: every provider reply is injected through the ``transport`` hook.
"""

from __future__ import annotations

import json
import os
import unittest

from providers import assistant_model


ENVIRONMENT = {
    "TILESIM_ASSISTANT_BASE_URL": "https://ai-pixel.online",
    "TILESIM_ASSISTANT_API_KEY": "unit-test-credential",
    "TILESIM_ASSISTANT_MODEL": "deepseek-v4-flash",
    "TILESIM_ASSISTANT_TIMEOUT_MS": "120000",
}
REASONING_SENTINEL = "hidden-reasoning-sentinel-must-never-be-returned"


class AssistantModelEnvironmentTest(unittest.TestCase):
    """Configuration, endpoint normalization and the public descriptor."""

    def setUp(self) -> None:
        self.saved = {name: os.environ.pop(name, None) for name in ENVIRONMENT}

    def tearDown(self) -> None:
        for name, value in self.saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    def configure(self, **overrides: str) -> None:
        merged = dict(ENVIRONMENT)
        merged.update(overrides)
        for name, value in merged.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    def test_channel_is_unconfigured_without_environment(self) -> None:
        self.assertIsNone(assistant_model.config_from_environment())
        descriptor = assistant_model.build_descriptor()
        self.assertEqual(descriptor["availability"], "unavailable")
        self.assertFalse(descriptor["configured"])
        self.assertEqual(descriptor["degradation_state"], "not_configured")
        self.assertEqual(descriptor["provider"]["provider_id"], "not_configured")

    def test_partial_configuration_is_reported_as_misconfigured(self) -> None:
        self.configure(TILESIM_ASSISTANT_API_KEY=None)
        with self.assertRaises(assistant_model.ProviderUnavailableError):
            assistant_model.config_from_environment()
        descriptor = assistant_model.build_descriptor()
        self.assertEqual(descriptor["degradation_state"], "misconfigured")
        self.assertEqual(descriptor["availability"], "unavailable")

    def test_base_url_is_normalized_to_one_chat_completions_endpoint(self) -> None:
        for candidate in ("https://ai-pixel.online", "https://ai-pixel.online/", "https://ai-pixel.online/v1"):
            self.configure(TILESIM_ASSISTANT_BASE_URL=candidate)
            config = assistant_model.config_from_environment()
            self.assertIsNotNone(config)
            self.assertEqual(config.endpoint, "https://ai-pixel.online/v1/chat/completions")
        self.configure(TILESIM_ASSISTANT_BASE_URL="https://ai-pixel.online/v1/chat/completions")
        config = assistant_model.config_from_environment()
        self.assertIsNotNone(config)
        self.assertEqual(config.endpoint, "https://ai-pixel.online/v1/chat/completions")
        self.configure(TILESIM_ASSISTANT_BASE_URL="https://ai-pixel.online/responses")
        with self.assertRaises(assistant_model.ProviderUnavailableError):
            assistant_model.config_from_environment()

    def test_timeout_has_a_default_and_a_supported_range(self) -> None:
        self.configure(TILESIM_ASSISTANT_TIMEOUT_MS=None)
        config = assistant_model.config_from_environment()
        self.assertIsNotNone(config)
        self.assertEqual(config.timeout_ms, assistant_model.DEFAULT_TIMEOUT_MS)
        for rejected in ("999", "600001", "not-a-number"):
            self.configure(TILESIM_ASSISTANT_TIMEOUT_MS=rejected)
            with self.assertRaises(assistant_model.ProviderUnavailableError):
                assistant_model.config_from_environment()

    def test_model_identity_must_be_one_token(self) -> None:
        self.configure(TILESIM_ASSISTANT_MODEL="deepseek v4 flash")
        with self.assertRaises(assistant_model.ProviderUnavailableError):
            assistant_model.config_from_environment()

    def test_descriptor_never_exposes_the_credential(self) -> None:
        self.configure()
        descriptor = assistant_model.build_descriptor()
        self.assertEqual(descriptor["availability"], "available")
        self.assertEqual(descriptor["provider"]["model_id"], "deepseek-v4-flash")
        self.assertNotIn(ENVIRONMENT["TILESIM_ASSISTANT_API_KEY"], json.dumps(descriptor))
        self.assertEqual(descriptor["limits"]["maximum_settings"], assistant_model.MAXIMUM_SETTINGS)

class AssistantModelDecisionTest(unittest.TestCase):
    """The opt-in Agent channel parses tool-call deltas without prose fences."""

    def setUp(self) -> None:
        self.saved = {name: os.environ.pop(name, None) for name in ENVIRONMENT}
        for name, value in ENVIRONMENT.items():
            os.environ[name] = value

    def tearDown(self) -> None:
        for name, value in self.saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    @staticmethod
    def chunk(*, name: str | None = None, arguments: str = "", index: int = 0, content: str | None = None) -> dict:
        function: dict[str, str] = {"arguments": arguments}
        if name is not None:
            function["name"] = name
        delta: dict = {"tool_calls": [{"index": index, "function": function}]}
        if content is not None:
            delta["content"] = content
        return {"model": "deepseek-v4-flash", "choices": [{"delta": delta}]}

    def decide(self, chunks: list[dict]) -> dict:
        seen: list[dict] = []

        def transport(config, payload):  # noqa: ANN001, ANN202
            seen.append(payload)
            return iter(chunks)

        result = assistant_model.agent_decision(
            [{"role": "user", "content": "检查吞吐"}],
            tools=[{"type": "function", "function": {"name": "query_verified_metrics"}}],
            transport=transport,
        )
        self.assertTrue(seen)
        self.assertIn("tools", seen[0])
        self.assertEqual(seen[0]["tool_choice"], "auto")
        return result

    def test_fragmented_tool_arguments_are_reassembled(self) -> None:
        result = self.decide(
            [
                self.chunk(name="query_verified_metrics", arguments='{"run_id":"'),
                self.chunk(arguments='run-1"}'),
            ]
        )
        self.assertEqual(result["kind"], "tool_call")
        self.assertEqual(result["tool_name"], "query_verified_metrics")
        self.assertEqual(result["arguments"], {"run_id": "run-1"})

    def test_malformed_tool_arguments_fail_closed(self) -> None:
        result = self.decide([self.chunk(name="query_verified_metrics", arguments="{bad")])
        self.assertEqual(result["kind"], "stop")
        self.assertEqual(result["reason"], "needs_human")
        self.assertEqual(result["parse_error"], "invalid_tool_arguments")

    def test_oversized_tool_arguments_fail_closed(self) -> None:
        result = self.decide([self.chunk(name="query_verified_metrics", arguments="x" * (assistant_model.MAXIMUM_TOOL_ARGUMENT_CHARACTERS + 1))])
        self.assertEqual(result["kind"], "stop")
        self.assertEqual(result["parse_error"], "tool_arguments_too_large")

    def test_json_decision_content_supports_stop_union(self) -> None:
        result = self.decide([{"choices": [{"delta": {"content": '{"kind":"stop","reason":"objective_reached"}'}}]}])
        self.assertEqual(result["kind"], "stop")
        self.assertEqual(result["reason"], "objective_reached")

    def test_json_decision_content_supports_ask_user_union(self) -> None:
        result = self.decide(
            [{"choices": [{"delta": {"content": '{"kind":"ask_user","question":"请确认优化目标"}'}}]}]
        )
        self.assertEqual(result["kind"], "ask_user")
        self.assertEqual(result["question"], "请确认优化目标")

    def test_json_decision_rejects_unknown_union_fields(self) -> None:
        result = self.decide(
            [{"choices": [{"delta": {"content": '{"kind":"stop","reason":"objective_reached","config":{"secret":true}}'}}]}]
        )
        self.assertEqual(result["kind"], "stop")
        self.assertEqual(result["parse_error"], "unknown_decision_field")

    def test_json_decision_rejects_a_stale_schema_version(self) -> None:
        result = self.decide(
            [{"choices": [{"delta": {"content": '{"schema_version":"tilesim.bridge.agent_decision.v0","kind":"stop","reason":"objective_reached"}'}}]}]
        )
        self.assertEqual(result["kind"], "stop")
        self.assertEqual(result["parse_error"], "unknown_decision_field")

    def test_multiple_tool_indices_fail_closed_instead_of_selecting_the_first(self) -> None:
        result = self.decide(
            [
                self.chunk(name="query_verified_metrics", arguments='{"run_id":"run-1"}', index=0),
                self.chunk(name="get_run_status", arguments='{"run_id":"run-1"}', index=1),
            ]
        )
        self.assertEqual(result["kind"], "stop")
        self.assertEqual(result["parse_error"], "multiple_tool_calls")

    def test_conflicting_tool_names_for_one_index_fail_closed(self) -> None:
        result = self.decide(
            [
                self.chunk(name="query_verified_metrics", arguments="{", index=0),
                self.chunk(name="get_run_status", arguments='"run_id":"run-1"}', index=0),
            ]
        )
        self.assertEqual(result["kind"], "stop")
        self.assertEqual(result["parse_error"], "multiple_tool_calls")
