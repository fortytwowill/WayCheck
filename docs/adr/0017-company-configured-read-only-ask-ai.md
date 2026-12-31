# Company-configured, read-only Ask AI

- Status: Accepted
- Date: 2026-12-31

## Context

Console roles need a way to ask questions about current Company operations without granting an AI provider write access or sharing another Company's data. Companies must control their own provider costs and credentials. Journey declarations contain personal information, so Travellers need notice when Company AI is enabled.

## Decision

- Each Company may configure its own Anthropic or OpenAI-compatible provider and encrypted key.
- Ask AI is optional and available only to authorised Console roles.
- The assistant may use only read-only, Company-scoped Live Board and Report totals tools. It cannot change operational data.
- Conversations are stored in Postgres, scoped to one Company and private to the Console user who started them. Owners can list, search, rename and delete their conversations, and deleting a conversation deletes its messages. Logs must not contain prompts, answers, credentials or provider error contents.
- The Journey declaration form discloses that the configured provider may receive the Traveller's name, route and Journey status when Ask AI is enabled.
- Requests are bounded and rate-limited per Company.

## Consequences

Companies bear provider costs and control their own key. Enabling Ask AI can send personal Journey information to that Company's selected provider. The UI disclosure makes this visible before declaration.

The endpoint hostname is resolved before each request. All returned addresses must be public, and the connection is pinned to the first validated address while the original hostname remains the HTTP host and TLS server name. Replayable requests retry only after classified pre-send network failures; ambiguous failures are not retried, and the request does not retry another validated address. This trades some availability for rebinding protection. This is not a complete defence against every network-layer attack; do not treat arbitrary endpoints as safe for untrusted configuration.

## Rejected

- A shared operator key: Company costs and provider choice would be hidden from Companies.
- Write-capable tools: unnecessary for answering operational questions and increase risk.
