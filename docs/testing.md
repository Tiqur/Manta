# Verification

Use the [README commands](../README.md). `scripts/study run build` checks TypeScript and writes `dist/`. Browser tests serve that directory on a separate port with temporary `ASTRA_DATA`; rebuild after changes. Never aim tests at the owner's profile or relay. Unit and browser tests use offline fixtures. The ChatGPT test initiates the local callback listener and cancels without following the authorization URL. It does not sign in. Avoid competing for port 1455 during an active login.

| Risk | How to check |
|---|---|
| Wrong model or credentials | `tests/unit/runtime.test.ts`: local store serialization and reopening, Pi API key lookup, bounded messages. Use fake credentials. |
| UI regression | `tests/e2e/workspace.spec.ts`: navigation, math, mobile parking, scratch isolation, hidden proof during Hint, auth boundaries. For styling, compare desktop and mobile screenshots to the Axiom HTML. |
| Misleading progress | Fixed dates and original attempts; assert first attempt vs hint vs correction vs delayed check. Test regrading in reverse order. |
| Work loss | Kill and relaunch test server against the same temporary root at each state transition. Verify ordered rows and provider dispatch count, not a success toast. |
| Handwriting | Synthetic labelled images and stubbed relay first. Check original byte identity, crop/overlay position, stale queue and duplicate delivery. Real plugin and returned marks need device evidence. |

For explicitly authorized live checks: use a tiny non-private prompt on the chosen account, verify model, streamed text and cancellation, then stop. Record pass/fail, account type and test boundaries, no personal content or tokens. Live success does not validate mathematical grading.
