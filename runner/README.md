# SOURCE · Orbio Incognito

Run the private model adapter on a computer you control with Node 24 LTS. From the folder **containing** `runner/` run the following commands.

```sh
npm ci --prefix runner
npm test --prefix runner
node runner/source.mjs doctor phala qwen/qwen4-35b-a3b
```

The doctor checks provider evidence. Phala and NEAR offer public evidence. The orbio-private evidence relay requires ORBIO_API_KEY. Read each status, including skips. It cannot establish that a paid request will succeed. The official client and provider availability may change.

## Connect to the Playground

Set `ORBIO_API_KEY` in the local terminal environment using your secret manager. In Bash you can also read it without echo or command history.

```bash
read -rsp 'Orbio API key: ' ORBIO_API_KEY && export ORBIO_API_KEY
echo
node runner/source.mjs link http://localhost:5173
```

Use the exact trusted site origin shown in the Playground in place of the example. One temporary link code will appear in the terminal. Paste that code into the **local runner** box. Never put your API key there. The code expires after five minutes and the listener binds to 127.0.0.1. The browser may ask to access the local network. If it blocks the connection, use the file workflow below.

Check the model, number of calls, fields, estimated charge and SHA-256 against the displayed request. Only type `RUN` at the terminal if you intend to use the account's balance. An estimate is not a price ceiling. Results return to the browser and are written locally with the private receipts. If you cancel during processing, an outstanding call may still incur a charge. No automatic retries. Reconcile the output folder and your Orbio account before retrying. Unset the key when finished.

## File workflow

Download the request from the Orbio panel. Treat both files as private and run from a directory outside your repository or place the files under `private/`.

```sh
node runner/source.mjs quote request.json
node runner/source.mjs run request.json result.json
unset ORBIO_API_KEY
```

The quote reads the current private catalogue without submitting any case. The run requires terminal consent or, for an automated job, an explicit `--approve-hash <64-hex-digest>` for this exact request. An output path must be new. Import `result.json` in the same Playground with unchanged inputs and provider. Do not upload the adjacent receipts directory. Results imported into SOURCE are user-supplied decisions. The hash binds request bytes, it does not prove who generated a file.

## What moves

One classification prompt is sent per case with the task text and allowed input values. The local case ID, baseline, expected outcome and other rows stay out of that prompt. Check the task and the values for identifying text yourself. The SDK verifies provider evidence and the returned receipt before exposing a decision. Its evidence scope varies by provider. There is no fallback to ordinary inference. All processing endpoints, the local operator and the software delivering the browser interface are trust boundaries. The separate vault protects stored material. It does not change the model transport.

The runner accepts at most 500 records and a 2 MB request. Output is limited to 256 tokens per record. Responses must be a single JSON object with the boolean property `decision`. Invalid output stops the job and can still be billable. Receipts for earlier accepted decisions remain available. Keep artifacts in a private directory and remove them after use.
