# OMP Pocket: desktop to elected phone

Native Collab shares a normal desktop conversation. This separate option transfers the **writer of a Pocket-created OMP**. It cannot take over an ordinary terminal or an archived session. Both sides remain on the same live worker, session and branch; reading or connecting never starts, wakes or claims it.

1. In the chosen workspace on the host, complete `/pocket setup`, elect the same-account paired **control** phone, and explicitly authorize a dedicated workspace.
2. In the local Pocket desktop controller, select an existing live Pocket session (or explicitly create a new one). Claim its writer and send a message. A claim never displaces an existing phone or desktop.
3. Review the workspace, session and selected phone, then explicitly offer its writer. While the 90-second invitation is pending, neither the previous desktop controller nor an ordinary phone claim can send. The original worker, model, journal and Linux lease remain untouched. Busy or changing stock sessions do not transfer.
4. The elected phone reviews the invitation in the exact session and confirms. Only then does the writer change. The old local writer is invalid; the issuing terminal can briefly check the acceptance receipt without writing. A reconnect must read and confirm again if the invitation is still pending; reconnecting after an accepted transfer does not automatically reacquire a lost phone seat. Do not resend a prompt after an unknown receipt.
5. Cancelling or waiting 90 seconds leaves the writer with the desktop. If the original local Pocket controller disappeared, explicitly recover **only its existing local desktop seat** after the invitation expires or is cancelled. This rotates the local controller credential, not the worker. It never overrides a phone seat. No local recovery is performed automatically.

There is no direct phone takeover API. The old `handoff` action remains disabled. A desktop invitation is not a general shell, Goal or archive access grant.

## Operator and wire boundaries

- Private host endpoints are exact POST `/pocket/desktop/{list,create,claim,read,send,offer,cancel,offerState,release,recovery,recover}` on the primary IPv4 loopback listener, never the Mobile tunnel. The supervisor pins the actual daemon and presents both its normal bearer and a **different**, daemon-incarnation-specific local operator proof. Neither credential may be supplied through a URL. Do not copy local writer/operator values to a phone or logfile.
- The phone receives only opaque workspace/session/generation references, invitation IDs and expiry. `desktopOffer` is read-only. `acceptDesktopOffer` requires the invitation just seen on the same authenticated connection, exact scope and explicit affirmative input. A received invitation or UI acknowledgement is not proof a model turn committed.
- Pending state and controller handles are bounded, local to a running daemon and never stored as user content. A daemon restart does not preserve a transferable live worker. The implementation never scans the host for a force-takeover target.
