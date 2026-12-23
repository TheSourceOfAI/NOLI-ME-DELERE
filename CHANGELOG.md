# NOLI release notes

## 1.4.0 · The Please Test

- Run a repeat control and two wording edits per case in Replay. Inspect flips, agreement and stable correct answers separately. Adversary shares the controlled wording generator.
- Test local specialists, approved in-browser models or a pinned local Ollama model through the SDK. Keep the 12 synthetic Meteora holdouts separate.
- Choose Stability to rank comparable measurements. Budget, field access, attestation, approval and fallback rules remain in effect. Existing policy defaults and the transfer protocol are unchanged.
- Export aggregate evidence only. The browser pins model and kernel revisions. The Ollama benchmark checks the local model digest around each pass.
- Build the 1.4.0 SDK with `npm run pack:sdk`. No database migration is needed for this update.

## 1.3.0 · Reviewed inference routing

Choose **Playground → Replay → Route**. Start with the default rules on synthetic cases, run a second engine, then compare accuracy, milliseconds per case and USD per correction. Route only uses comparable results in the current tab. It reports missing figures as unknown. Changed inputs invalidate approval. Invalid model output and cancellation stop a run without saving a partial score.

The browser can execute rules and a loaded WebLLM model. Model downloads require consent. Ollama and hosted providers use the existing manual hand-off. The browser cannot guarantee a provider's charge or verify a file's hardware origin. Requiring verified attestation therefore excludes every browser candidate.

The [SDK](sdk/README.md) runs rules and loopback Ollama. Trusted applications can add verified provider adapters. Policy defaults to device-only execution and zero cost. Paid and off-device attempts each require approval. The router reserves a candidate's whole-job cap before dispatch. A candidate without an enforceable cap cannot run. Only a confirmed availability failure permits fallback.

## 1.2 · Distribution and verification

The self-hosted app includes the interactive cassette, keyboard controls, a reduced-motion mode and the Replay shortcut at `/?replay=1`. The standalone npm package includes the routing engine, market fixtures and the agent client. The companion and runner archives use NOLI names.

### Upgrading an integration

- Import `createNoli` from `@noli/sdk`. Rename the previous SDK session and user settings to `NOLI_SESSION_TOKEN` and `NOLI_USER_ID`.
- Use `NOLI_MCP_IMPORTS` and `NOLI_MCP_APPROVED_SHA256` for optional permissions and `NOLI_RECEIPTS` for receipt storage. Refresh the tool list in MCP clients and update allowlists to the `noli_` prefix.
- Existing request, encrypted vault and settlement wire formats stay unchanged. Keep backups of encrypted vaults and preserve the passphrase.
- Run `npm ci`, `npm ci --prefix runner` and `npm ci --prefix connect` with Node 24.22.1 or later. Run `npm test` and `npm run build`, then `npm run test:sdk`. The last command installs the packed package in a fresh consumer project. A new site build clears the dist directory.

### Integration checks

| Command | What it exercises |
| --- | --- |
| `npm run test:connected` | Playwright with public catalogues and a disposable database populated by this repository's migrations. Install Chromium first. |
| `npm run test:webllm` | Downloads a small WebLLM model, sends one synthetic classification through a real WebGPU adapter, checks the output shape and releases the model. Set `NOLI_HEADFUL=1` if your GPU driver needs a window. |
| `npm run test:ollama` | Local fallback and scoring on 13 synthetic decisions. Requires a running local Ollama with cloud disabled and the model `qwen2.5:0.5b` or `NOLI_OLLAMA_MODEL`. |
| `npm run test:devnet` | Reads a finalized devnet transfer and checks reconciliation and incorrect payment terms. Sends no funds. |

Provider pricing, attestation, inference, and wallet authorisation are distinct checks. A price response does not demonstrate paid inference. Verification of a past transaction does not exercise a new wallet signature. The [Connect guide](connect/README.md) covers optional provider setup.
