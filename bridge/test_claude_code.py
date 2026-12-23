"""Desktop assistant isolation, tool and submission boundaries."""

import importlib.util
import json
import unittest
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from api.claude_code import local_request
from services import claude_code, claude_tools, model_provider


class LocalAssistantTest(unittest.TestCase):
    def test_same_origin_loopback_only(self):
        headers = Message()
        headers['Content-Type'] = 'application/json'
        headers['Host'] = '127.0.0.1:5174'
        handler = SimpleNamespace(headers=headers, client_address=('127.0.0.1', 1234))
        self.assertFalse(local_request(handler))
        headers['Origin'] = 'http://127.0.0.1:5174'
        self.assertTrue(local_request(handler))
        headers.replace_header('Origin', 'http://127.0.0.1:5175')
        self.assertFalse(local_request(handler))
        headers.replace_header('Origin', 'https://other.example')
        headers.replace_header('Host', 'other.example')
        self.assertFalse(local_request(handler))

    def test_normalizes_messages_roots_and_rejects_misconfiguration(self):
        request = dict(model='sonnet', mode='test', api_key='test', base_url='https://api.example/gateway/v1/messages/')
        self.assertEqual(claude_code.validate(request)['base_url'], 'https://api.example/gateway')
        for invalid in ('https://api.example?key=bad', 'http://other.example', 'https://me@api.example',
                        'file:///tmp', 'https://api.example/v1/chat/completions', 'https://127.0.0.1:123456'):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                claude_code.validate({**request, 'base_url': invalid})
        for bad in ({'api_key': 'key\nbad'}, {'mode': 'chat'}, {'messages': [{'role': 'system', 'text': 'test'}]},
                    {'mode': 'chat', 'messages': [{'role': 'user', 'text': 'x' * 8001}]}):
            with self.assertRaises(ValueError):
                claude_code.validate({**request, **bad})

    def test_keeps_large_integers_and_paginates_evidence(self):
        payload = {'a/b': [{'time_ps': 9007199254740993}], 'trace': 'a' * 18000}
        self.assertEqual(claude_tools.page(payload, '/a~1b/0/time_ps', 0), '9007199254740993')
        self.assertIn('"next_offset":12000', claude_tools.page(payload, '/trace', 0))
        for path in ('/a~1b/-1', '/a~1b/00', '/a~1b/length', '/~2'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                claude_tools.page(payload, path, 0)


class AssistantToolsTest(unittest.IsolatedAsyncioTestCase):
    async def test_display_chart_reads_ordered_reports_only(self):
        events = []
        rows = [dict(run_id=rid, status="completed", report={"complete_events": i}) for i, rid in enumerate(["a", "b"])]
        with patch.object(claude_tools, "cli", side_effect=rows) as cli:
            args = dict(command="display.chart", run_ids=["a", "b"], chart="line", metric="complete_events")
            await claude_tools.invoke_cli(Path("."), 5174, lambda name, data: events.append(data), args)
            self.assertEqual(events[-1]["visual"], {"kind": "line", "metric": "complete_events", "runs": rows})
            self.assertTrue(all(call.args[2] == "run.summary" for call in cli.call_args_list))
            args["run_ids"] = ["a", "a"]
            await claude_tools.invoke_cli(Path("."), 5174, lambda name, data: events.append(data), args)
            self.assertEqual(events[-1]["state"], "failed")
            self.assertEqual(cli.call_count, 2)

    async def test_model_tools_emit_only_compact_evidence_for_cards(self):
        events = []
        runs = [{'run_id': 'run-a', 'report': {'complete_events': 0}}, {'run_id': 'run-b', 'report': None}]
        with patch.object(claude_tools, 'cli', new_callable=AsyncMock) as cli:
            for cmd, payload, extra in [
                ('run.summary', runs[0], {'reports': runs[:1]}),
                ('run.compare', {'runs': runs}, {'reports': runs}),
                ('run.list', {'runs': []}, {'recent': []}),
            ]:
                cli.return_value = payload
                await claude_tools.invoke_cli(Path('.'), 5174, lambda name, data: events.append((name, data)),
                                               {'command': cmd})
                self.assertEqual(events[-1], ('tool', {'command': cmd, 'state': 'done', **extra}))

    async def test_artifact_selection_returns_only_verified_location_to_dashboard(self):
        events = []
        args = dict(command='artifact.get', run_id='run-a', artifact_id='metrics', pointer='/request_metrics/1')
        source = dict(run_id='run-a', artifact_id='metrics', pointer='/request_metrics/1', sha256='a' * 64)
        result = {'source': source, 'value': {'ttft_ps': 9007199254740993}}
        with patch.object(claude_tools, 'cli', return_value=result):
            def emit(name, data):
                events.append(data)
            response = await claude_tools.invoke_cli(Path('.'), 5174, emit, args)
            self.assertEqual(response['content'][0]['text'], '{"ttft_ps":9007199254740993}')
            self.assertEqual(events[-1], {'command': 'artifact.get', 'state': 'done', 'source': source})
            response = await claude_tools.invoke_cli(Path('.'), 5174, emit, {**args, 'pointer': '/request_metrics/0'})
            self.assertTrue(response['isError'])
            self.assertNotIn('source', events[-1])

    async def test_proposal_runs_only_validation_and_requires_success(self):
        events = []
        sdk = SimpleNamespace(tool=lambda *_args: lambda f: f, create_sdk_mcp_server=lambda **kw: kw['tools'][0])
        invoke = claude_tools.tool_server(sdk, Path('.'), 5174, lambda name, data: events.append((name, data)))
        raw = '{"scenario_id":"example","time_ps":9007199254740993}'
        args = {'command': 'experiment.propose', 'request_json': raw}
        with patch.object(claude_tools, 'cli', new_callable=AsyncMock) as cli:
            for command in ('run.create', 'run.delete', 'auth.login', 'other'):
                self.assertTrue((await invoke({'command': command}))['isError'])
            cli.assert_not_awaited()
            cli.return_value = {'valid': False}
            self.assertTrue((await invoke(args))['isError'])
            self.assertNotIn('proposal', [event for event, _ in events])
            cli.return_value = {'valid': True}
            self.assertFalse((await invoke(args))['isError'])
            cli.assert_awaited_with(Path('.'), 5174, 'experiment.validate', args, raw)
            self.assertIn(('proposal', {'request_json': raw}), events)

    async def test_skill_is_installed_and_key_stays_out_of_prompt_and_transcript(self):
        events = []
        workspaces = []
        document = dict(mode='chat', base_url='https://api.example', model='sonnet', api_key='test-secret',
                        messages=[{'role': 'user', 'text': 'Show metrics'}])

        async def query(*, prompt, options):
            directory = Path(options.cwd)
            workspaces.append(directory)
            self.assertTrue((directory / '.claude/skills/tilesim-cli/SKILL.md').is_file())
            self.assertEqual(options.skills, ['tilesim-cli'])
            self.assertEqual(options.tools, ['Skill'])
            self.assertEqual(options.allowed_tools, ['mcp__tilesim__cli'])
            self.assertIn('TileSim selection', options.system_prompt)
            self.assertNotIn('## Terminal setup', options.system_prompt)
            self.assertTrue(options.strict_mcp_config)
            self.assertEqual(options.env['ANTHROPIC_API_KEY'], document['api_key'])
            self.assertNotIn(document['api_key'], str([item async for item in prompt]) + options.system_prompt)
            yield sdk.ResultMessage()

        sdk = SimpleNamespace(query=query, ClaudeAgentOptions=SimpleNamespace,
                              StreamEvent=type('StreamEvent', (), {}), AssistantMessage=type('AssistantMessage', (), {}),
                              ResultMessage=type('ResultMessage', (), {'is_error': False, 'result': 'Reply'}))
        with patch.object(claude_code, 'tool_server', return_value={}):
            await claude_code.stream(sdk, Path(__file__).resolve().parents[1], 5174, document,
                                     lambda name, data: events.append((name, data)))
        self.assertFalse(workspaces[0].exists())
        self.assertEqual(events, [('text', {'text': 'Reply'}), ('terminal', {})])


@unittest.skipUnless(importlib.util.find_spec('httpx'), 'optional local assistant dependencies')
class ModelProviderTest(unittest.IsolatedAsyncioTestCase):
    async def test_catalogue_only_reads_pages_and_filters_duplicate_and_invalid_ids(self):
        import httpx

        requests = []

        def respond(request):
            requests.append(request)
            if 'after_id' in request.url.params:
                return httpx.Response(200, json={'data': [{'id': 'a'}, {'id': 'b', 'name': 'Basic'}]})
            return httpx.Response(200, json={
                'data': [{'id': 'a'}, {'id': 'bad id'}, None], 'has_more': True, 'last_id': 'a',
            })

        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        with patch.object(httpx, 'AsyncClient', return_value=client):
            event, data = await model_provider.probe(dict(mode='models', base_url='https://example.test', api_key='test'))
        self.assertEqual(event, 'models')
        self.assertEqual(data['models'], [{'id': 'a', 'name': 'a'}, {'id': 'b', 'name': 'Basic'}])
        self.assertFalse(data['partial'])
        self.assertEqual([r.method for r in requests], ['GET', 'GET'])
        self.assertEqual(requests[1].url.params['after_id'], 'a')
        self.assertEqual(requests[1].url.path, '/v1/models')

    async def test_probe_only_sends_one_short_message_and_sanitizes_provider_errors(self):
        import httpx

        requests = []

        def respond(request):
            requests.append(request)
            return httpx.Response(401, json={'error': 'example secret from upstream'})

        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        document = dict(mode='test', base_url='https://example.test', model='selected', api_key='test')
        with patch.object(httpx, 'AsyncClient', return_value=client):
            event, data = await model_provider.probe(document)
        self.assertEqual(event, 'error')
        self.assertIn('API Key', data['message'])
        self.assertNotIn('secret', data['message'])
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].method, 'POST')
        self.assertEqual(requests[0].url.path, '/v1/messages')
        body = json.loads(requests[0].content)
        self.assertEqual(body['max_tokens'], 1)
        self.assertEqual(body['model'], 'selected')
        self.assertEqual(len(body['messages']), 1)

    async def test_openai_gateway_uses_bearer_only_and_caps_reasoning_model_probe(self):
        import httpx

        params = dict(mode='test', protocol='openai', api_key='test', model='gpt-5-mini')
        for base, expected in [('https://example.test', 'https://example.test/v1'),
                               ('https://example.test/api/v3/chat/completions/', 'https://example.test/api/v3')]:
            document = claude_code.validate({**params, 'base_url': base})
            self.assertEqual(document['base_url'], expected)
        with self.assertRaises(ValueError):
            claude_code.validate({**params, 'base_url': 'https://example.test/v1/messages'})

        def respond(request):
            self.assertEqual(request.headers['Authorization'], 'Bearer test')
            self.assertNotIn('x-api-key', request.headers)
            self.assertEqual(request.url.path, '/api/v3/chat/completions')
            body = json.loads(request.content)
            self.assertEqual(body['max_completion_tokens'], 1)
            self.assertNotIn('max_tokens', body)
            return httpx.Response(200, json={'choices': [{'message': {'role': 'assistant', 'content': ''}}]})

        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        with patch.object(httpx, 'AsyncClient', return_value=client):
            event, _ = await model_provider.probe(document)
        self.assertEqual(event, 'health')

    async def test_openai_tool_fragments_require_validated_proposal(self):
        import httpx

        document = claude_code.validate(dict(mode='chat', protocol='openai', api_key='dummy-secret',
                                             model='example', base_url='https://example.test/v1',
                                             messages=[{'role': 'user', 'text': 'Prepare a simulation'}]))
        raw = '{"scenario_id":"s1_des_example","time_ps":9007199254740993}'
        args = json.dumps({'command': 'experiment.propose', 'request_json': raw})
        events = []

        def respond(request):
            self.assertNotIn(b'dummy-secret', request.content)
            body = json.loads(request.content)
            self.assertIn('TileSim CLI', body['messages'][0]['content'])
            if body['messages'][-1]['role'] == 'tool':
                self.assertTrue(json.loads(body['messages'][-1]['content'])['awaiting_user_submission'])
                return httpx.Response(200, json={'choices': [{'message': {'content': 'Ready'}}]})
            pieces = [{'index': 0, 'id': 'a', 'function': {'name': 'tilesim_cli', 'arguments': args[:6]}},
                      {'index': 0, 'function': {'arguments': args[6:]}}]
            frames = [json.dumps({'choices': [{'delta': {'tool_calls': [piece]}}]}) for piece in pieces]
            data = ''.join('data: ' + frame + '\n\n' for frame in [*frames, '[DONE]'])
            return httpx.Response(200, headers={'content-type': 'text/event-stream'}, text=data)

        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        with patch.object(httpx, 'AsyncClient', return_value=client), patch.object(claude_tools, 'cli', return_value={'valid': True}) as cli:
            await claude_code.stream(None, Path(__file__).resolve().parents[1], 5174, document,
                                     lambda name, data: events.append((name, data)))
        cli.assert_awaited_once()
        self.assertEqual(cli.await_args.args[2], 'experiment.validate')
        self.assertIn(('proposal', {'request_json': raw}), events)
        self.assertEqual(events[-2:], [('text', {'text': 'Ready'}), ('terminal', {})])
