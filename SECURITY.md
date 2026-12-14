# Security and data boundaries

[Data visibility](#where-the-data-goes) · [Vault](#vault) · [Rules and bids](#rules-and-bids) · [Connect pairing](#connect-pairing) · [Runner](#runner) · [Reporting](#reporting-problems) · [Dependencies](#dependency-review)

## Where the data goes

| Material | Visible to | Notes |
| --- | --- | --- |
| Challenge title, description, meaning of a yes decision, field names, review cap, deadline, case count, penalty | Anyone viewing the exchange | Use generic examples. Never paste cases, addresses or secrets into a public description. |
| Account handle | Anyone viewing the exchange | Choose a pseudonym. Authentication email is handled by the identity service. |
| Submitted rules, quote and seller note | The seller, the challenge owner and privileged database operators | Database policies limit ordinary members. The buyer inspects and executes the rules on their device. |
| Cases, answer key, baseline, local reports | Your device by default | Downloads can contain plaintext. Treat device backups, shared computers and clipboard sync as separate disclosure channels. |
| Approved Orbio input | The local runner and the selected model execution environment | One task and record per call. Review free text for identifying or confidential data. |
| Import identifiers and results | Your selected provider, local companion and paired browser tab | Identifiers may appear in upstream logs. Redaction can miss sensitive information. Candidate fields and free text need review. |
| Phala evaluation | The pinned worker sees approved input, correct answers, original decisions and the selected rule specs | Release each job explicitly. Verify the deployment pins independently. Case notes and bid submissions are excluded. The evaluator returns a signed aggregate. |
| Published GitHub check | Readers of the selected repository | A separate command requires confirmation of the exact target and aggregate figures. |
| Devnet purchases | The seller sees approved input and payment information. The facilitator and chain can see transaction details. | Only send public or synthetic data. A receipt from a seller alone cannot prove settlement. |
| MCP requests and responses | The MCP host and its configured services | The default tools exclude private provider imports and exchange writes. Tools may still receive private data pasted by the operator. |
| Final totals and winner | Readers of the closed challenge | These are figures reported by the buyer. Private scoring prevents the server from reproducing the results on its own. |

## Vault

ML-KEM-768 establishes a shared secret. HKDF derives the content key. AES-256-GCM protects the saved content and detects changes during recovery. Keep the recovery key outside the folder where you save the encrypted vault. Before discarding the only other copy, test recovery on a trusted device. Losing the only recovery key makes that encrypted copy unusable.

Encryption protects the saved bytes. Anyone with the recovery secret and the ciphertext can read them. The open page and the code delivered to it can see unlocked content. A compromised browser, malicious extension or compromised web host can expose plaintext. JavaScript garbage collection makes guaranteed memory erasure impractical. For especially sensitive work, review the code and run it on a controlled machine. Use HTTPS outside local development.

## Rules and bids

Specialists are bounded, versioned data. A submission may match a field or compose conditions. Never accept executable source, eval, dynamic script imports or seller URLs in a rule. RLS controls which database rows are visible. Triggers enforce the bidder, price, field set and challenge state at write time. A database service key bypasses RLS and must stay out of the web app.

Winning scores are useful for evaluating a private dataset. They do not establish model quality on future traffic, prove test-set independence or create an enforceable payment. A small set of cases or unusually detailed aggregate scores can itself reveal information. Use a sufficiently large evaluation set before sharing a result.

## Connect pairing

Connect is a 30-minute session on the IPv4 loopback interface. The exact trusted origin and temporary pairing code gate access. Closing the tab forgets the browser copy. Stop the local process to invalidate the code. Use separate sessions and credentials for unrelated clients. Keep provider tokens only in local process settings. A trusted paired page can request data and use configured services, including optional remote evaluation. Never pair with an unfamiliar host. Paid model calls also require confirmation in the terminal.

The optional evaluator uses a separate ML-KEM-768 session per job. It checks current TDX evidence, pinned measurements and session binding before sending the encrypted job. The evaluator sees the decrypted payload. Its Ed25519 signatures and platform attestation use classical cryptography. Inspect the worker and pins before using real data. See [deployment details](connect/README.md).

## Runner

The one-job link only listens on IPv4 loopback. It checks the Host, exact allowed origin, content type, temporary bearer code and payload size. It stops taking jobs after one valid request. The code expires after five minutes. A separate terminal prompt authorizes spending. The file workflow does not require a loopback connection. For either flow, verify what the task and field values reveal before consenting.

The official adapter checks provider evidence, seals the prompt and checks the receipt. Check the scope of each provider in the SDK and the per-check output of `doctor`. A successful preflight does not establish key custody, operator integrity or the accuracy of a model answer. The vault algorithm is separate from the provider transport.

If a run stops after submission, check charges and the receipt directory before any retry. A JSON result with a matching request digest can still be authored by anyone with the request. Keep provider evidence for separate review.

## Reporting problems

Reproduce problems with synthetic data. Do not put secrets, recovery keys, receipts or real cases into an issue, screenshot or support message. Revoke exposed credentials with their issuer and rotate any affected vault by creating a new key and resealing trusted data.

## Dependency review

The application, local model runner and companion use separate lockfiles. The runner pins Undici 7.30.5. The remaining low-severity advisory [GHSA-848j-6mx2-7j84](https://github.com/advisories/GHSA-848j-6mx2-7j84) concerns signature generation in elliptic. It appears through the Phala quote verifier dependency chain. The verifier's compatibility code imports a public key and verifies a signature. SOURCE does not use elliptic to sign with a private key. Retest the evidence and receipt checks when upgrading the provider SDK.
