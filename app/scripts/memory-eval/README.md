# Memory Evaluation

The memory evaluation uses ten synthetic 220-turn fixtures with twenty fixed facts each. It runs the production compaction path and writes evidence to a new output directory. The default mechanical run makes no network requests:

```sh
npm run test:memory-eval
npm run eval:memory -- --mode mechanical --output <new-directory>
```

Model compaction is opt-in and requires a private stdin connection record; do not put credentials in command-line arguments or files. Supply one JSON line containing `providerId`, `model`, `baseUrl`, `protocol`, and `apiKey` through an approved private stdin mechanism. The current scope accepts DeepSeek model names and HTTPS endpoints only, with no URL credentials, query, or fragment. The runner uses temporary in-memory settings rather than reading or changing saved user connections.

Probe requests are a separate opt-in and are accepted only with `--mode model --stdin-connection` and an explicit decimal `--probe-limit` from 1 through 200:

```sh
npm run eval:memory -- --mode model --stdin-connection --probes --probe-limit 20 --output <new-directory>
```

The limit is a hard cap on probe requests for that run. Model compaction requests are additional: a complete model run may make up to ten compaction requests plus the requested probe limit. Requests are sequential, use one configured provider with one attempt and no failover, and each probe request has a 30-second timeout. No live probe is run by tests or by the default command.

A probe sends only the compressed memory and one fixed question. The report stores an outcome (`exact_match`, `unknown`, `incorrect`, or `request_failed`) and an answer SHA-256, not the answer text. Exact matching compares the unmodified answer with the fixture value. The resulting exact-match rate is only a synthetic exact-match probe metric; it is not semantic recall, a hallucination rate, or proof of general long-conversation performance. Probe status and scores do not affect compaction `executionPassed`, `qualityPassed`, or manual review.

Compaction quality remains `not_run` until all required rows receive independent line-by-line human review. H1 remains partial until a real supplier run and that review are completed; this harness and its deterministic tests alone are not model-quality evidence. Do not add paid evaluation to smoke tests or CI.

The v2 evidence sampler preserves original record indices, reserves bounded slots for known record categories, and reports omitted records and head/tail excerpts. Categories are not a trust or completion verdict. The mechanical audit checks the exact report, increasing source indices and exact source excerpts. Excerpts have unknown semantic hallucination rate even when their characters are source-verifiable; complete unchanged records may use the existing strictly scoped zero-generation provenance result. The source hash set now includes `sessionCompressionEvidence.ts`; an older report without that dependency is not an acceptance proof for this implementation.

Run the deterministic source-retention regression separately (no model request):

```sh
node --import tsx --test scripts/session-compression-evidence.test.mjs
```
